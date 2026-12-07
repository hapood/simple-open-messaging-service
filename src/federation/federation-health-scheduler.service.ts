import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import * as tables from '../database/schema.js';
import { DiscoveryService } from './discovery.service.js';
import { FederationPeerLifecycle } from './federation-peer-lifecycle.js';
import { FederationPeerRuntimeService } from './federation-peer-runtime.service.js';
import { KeypairService } from './keypair.service.js';
import { loadFederationRuntimeConfig } from './federation.config.js';
import { LOCAL_FEDERATION_IDENTITY_ACTIVATED } from './local-federation-identity.events.js';

const MAX_CONCURRENCY = 4;
const MAX_PENDING = 32;

interface PeerTask {
  domain: string;
  namespaceId: number;
}

/** The single periodic federation maintenance loop. Every round, for each
 *  establishing/available/degraded peer, it runs an outbound Health check and
 *  — on success — refreshes the SRV route and conditionally refreshes the
 *  cached certificate set (coverage-based; the refresh itself is single-flight
 *  and rate-limited inside DiscoveryService). This is the only scheduler that
 *  drives peer-key freshness and SRV discovery; there is no separate key-refresh
 *  timer and no lazy SRV TTL. */
@Injectable()
export class FederationHealthSchedulerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(FederationHealthSchedulerService.name);
  private readonly config = loadFederationRuntimeConfig();
  private readonly pending: PeerTask[] = [];
  private readonly inFlight = new Set<string>();
  private roundActive = false;
  private scanExhausted = false;
  private scanCursor: string | null = null;
  private refilling = false;
  private timer: NodeJS.Timeout | undefined;
  private startup: Promise<void> | undefined;
  private stopped = false;

  constructor(
    private readonly database: DatabaseService,
    private readonly peerLifecycle: FederationPeerLifecycle,
    private readonly discovery: DiscoveryService,
    private readonly keypair: KeypairService,
    private readonly runtime: FederationPeerRuntimeService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Nest does not guarantee ordering between providers' bootstrap hooks. Await the
    // identity lifecycle explicitly so the first Health round can never observe a
    // pre-rebinding local domain or start before namespace 0 is ready.
    await this.keypair.initialize();
    if (this.stopped) return;
    if (!this.keypair.getStatus().available) {
      this.logger.log(
        'federation health scheduler idle until a domain is confirmed',
      );
      return;
    }
    await this.startOnce();
  }

  @OnEvent(LOCAL_FEDERATION_IDENTITY_ACTIVATED)
  async onIdentityActivated(): Promise<void> {
    await this.startOnce();
  }

  private async startOnce(): Promise<void> {
    if (this.stopped || !this.keypair.getStatus().available) return;
    // Bootstrap and repeated activation notifications share the same startup,
    // including the reachability reset. Failed startup remains retryable.
    this.startup ??= this.startMaintenance().catch((error) => {
      this.startup = undefined;
      throw error;
    });
    await this.startup;
  }

  private async startMaintenance(): Promise<void> {
    // Reachability is process-ephemeral. Never admit ordinary S2S work from a
    // persisted pre-restart `available` observation: the first successful
    // Health round restores each peer and emits the normal availability wake.
    await this.database.db
      .update(tables.identityNamespace)
      .set({
        trustLevel: 'degraded',
        remoteServiceReachable: false,
        degradedAt: new Date(),
        degradationReason: 'awaiting Health after process startup',
      })
      .where(
        and(
          gt(tables.identityNamespace.id, 0),
          eq(tables.identityNamespace.active, true),
          eq(tables.identityNamespace.trustLevel, 'available'),
        ),
      );
    if (this.stopped) return;
    this.startRound();
    this.scheduleNext();
  }

  onApplicationShutdown(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.length = 0;
    this.roundActive = false;
  }

  private scheduleNext(): void {
    if (this.stopped || this.timer) return;
    const timer = setTimeout(() => {
      this.timer = undefined;
      this.startRound();
      this.scheduleNext();
    }, this.config.peerKeyRefreshPollMs);
    timer.unref?.();
    this.timer = timer;
  }

  startRound(): void {
    if (this.stopped || this.roundActive) return;
    this.roundActive = true;
    this.scanExhausted = false;
    this.scanCursor = null;
    void this.refill();
  }

  private async refill(): Promise<void> {
    if (!this.roundActive || this.scanExhausted || this.refilling) return;
    const capacity = MAX_PENDING - this.pending.length;
    if (capacity <= 0) return;
    this.refilling = true;
    try {
      const rows = await this.database.db.query.identityNamespace.findMany({
        where: and(
          inArray(tables.identityNamespace.trustLevel, [
            'establishing',
            'available',
            'degraded',
          ]),
          eq(tables.identityNamespace.active, true),
          eq(tables.identityNamespace.localServiceAvailable, true),
          ...(this.scanCursor === null
            ? []
            : [gt(tables.identityNamespace.domain, this.scanCursor)]),
        ),
        columns: { id: true, domain: true },
        orderBy: asc(tables.identityNamespace.domain),
        limit: capacity,
      });
      if (this.stopped) return;
      if (rows.length === 0) {
        this.scanExhausted = true;
      } else {
        this.scanCursor = rows.at(-1)!.domain;
        for (const row of rows) {
          if (row.id != null && row.domain != null)
            this.pending.push({
              domain: row.domain,
              namespaceId: row.id,
            });
        }
      }
    } catch (error) {
      this.logger.warn(
        `Health scheduler scan failed: ${(error as Error).message}`,
      );
      this.scanExhausted = true;
    } finally {
      this.refilling = false;
      this.pump();
    }
  }

  private pump(): void {
    if (this.stopped) return;
    while (this.inFlight.size < MAX_CONCURRENCY && this.pending.length > 0) {
      const task = this.pending.shift()!;
      this.inFlight.add(task.domain);
      void this.runOne(task)
        .catch((error) =>
          this.logger.debug(
            `Health ${task.domain}: ${(error as Error).message}`,
          ),
        )
        .finally(() => {
          this.inFlight.delete(task.domain);
          this.pump();
          void this.refill();
        });
    }
    if (
      this.roundActive &&
      this.scanExhausted &&
      this.pending.length === 0 &&
      this.inFlight.size === 0
    ) {
      this.roundActive = false;
      this.scanCursor = null;
    }
  }

  /** One peer per round: outbound Health, then — on success — SRV refresh and a
   *  coverage-based certificate refresh. Both maintenance steps are best-effort and
   *  never turn a successful Health result into a failure; they run as fire-and-forget
   *  so the Health scheduler's concurrency is not blocked by discovery I/O. */
  private async runOne(task: PeerTask): Promise<void> {
    const cooldown = this.runtime.getCooldown(task.namespaceId);
    const status = await this.peerLifecycle.checkHealth(task.domain);
    if (this.stopped) return;
    if (cooldown !== null && status === 'available') {
      const current = await this.database.db.query.identityNamespace.findFirst({
        where: and(
          eq(tables.identityNamespace.id, task.namespaceId),
          eq(tables.identityNamespace.active, true),
        ),
        columns: { trustLevel: true },
      });
      if (this.stopped) return;
      await this.runtime.completePeriodicHealth(
        task.namespaceId,
        cooldown,
        current?.trustLevel === 'available',
      );
    }
    if (this.stopped) return;
    // Health succeeded: refresh the SRV route so DNS edits propagate at the
    // Health cadence, and conditionally refresh the cached certificate set.
    void this.discovery.refreshRoute(task.domain);
    void this.discovery.refreshPeerCertificateIfNeeded(
      task.domain,
      task.namespaceId,
    );
  }
}
