import { HttpStatus, Injectable } from '@nestjs/common';
import {
  and,
  count,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  notInArray,
  sql,
} from 'drizzle-orm';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import { DatabaseService } from '../database/database.service.js';
import * as tables from '../database/schema.js';
import { DiscoveryService } from './discovery.service.js';
import {
  FEDERATION_PROTOCOL_VERSION,
  selectFederationProtocolVersion,
} from './federation-protocol.js';
import { FederationRecognitionService } from './federation-recognition.service.js';
import { FederationTransportError } from './federation-errors.js';
import { FederationPeerRuntimeService } from './federation-peer-runtime.service.js';

/** Owns peer trust state, liveness bookkeeping, and administrative lifecycle operations. */
@Injectable()
export class FederationPeerLifecycle {
  private static readonly LAST_SUCCESS_WINDOW_MS = 60_000;
  private readonly lastSuccessSentAt = new Map<string, number>();

  constructor(
    private readonly database: DatabaseService,
    private readonly recognition: FederationRecognitionService,
    private readonly discovery: DiscoveryService,
    private readonly runtime: FederationPeerRuntimeService,
  ) {}

  /** Pure local gate for an ordinary outbound S2S operation. Never starts recognition or network IO. */
  async checkOutboundReady(domain: string): Promise<number> {
    const existing = await this.database.db.query.identityNamespace.findFirst({
      where: eq(tables.identityNamespace.domain, domain),
    });
    if (existing?.trustLevel === 'halted') {
      const code = this.isFatalCode(existing.haltCode)
        ? existing.haltCode
        : BusinessCode.FEDERATION_IDENTITY_MISMATCH;
      throw new BusinessException(
        code,
        existing.haltReason ?? `${domain} federation relationship is halted`,
        HttpStatus.CONFLICT,
      );
    }
    if (existing?.trustLevel === 'degraded') {
      throw new FederationTransportError(
        `${domain} is degraded; waiting for Health recovery`,
      );
    }
    if (
      existing?.trustLevel === 'available' &&
      existing?.active === true &&
      existing.localServiceAvailable &&
      existing.peerAcceptanceConfirmed
    ) {
      this.runtime.assertBusinessAllowed(existing.id);
      return existing.id;
    }
    throw new BusinessException(
      BusinessCode.FEDERATION_RECOGNITION_REQUIRED,
      `${domain} peer acceptance is not established`,
      HttpStatus.UNAUTHORIZED,
    );
  }

  /** Explicit recovery path used by the reconnect worker, never by a business read or write. */
  async recoverPeerRecognition(domain: string): Promise<void> {
    const peer = await this.database.db.query.identityNamespace.findFirst({
      where: eq(tables.identityNamespace.domain, domain),
      columns: { trustLevel: true },
    });
    if (peer?.trustLevel !== 'establishing') {
      throw new BusinessException(
        BusinessCode.FEDERATION_RECOGNITION_REQUIRED,
        `${domain} is not eligible for automatic recovery`,
        HttpStatus.CONFLICT,
      );
    }
    await this.recognition.recognize(domain);
  }

  /** Pure local recognition check used only to choose whether an explicit bootstrap is required. */
  async hasCompleteRecognition(domain: string): Promise<boolean> {
    const existing = await this.database.db.query.identityNamespace.findFirst({
      where: eq(tables.identityNamespace.domain, domain),
    });
    return (
      existing?.trustLevel !== 'halted' &&
      existing?.active === true &&
      existing.localServiceAvailable &&
      existing.peerAcceptanceConfirmed
    );
  }

  /** Explicit signed Health round trip. An available/degraded result acknowledges peer recognition
   * and refreshes reachability; unavailable only degrades reachability. */
  async checkHealth(domain: string) {
    return this.recognition.checkHealth(domain);
  }

  async probeHealth(namespaceId: number) {
    const peer = await this.database.db.query.identityNamespace.findFirst({
      where: and(
        eq(tables.identityNamespace.id, namespaceId),
        eq(tables.identityNamespace.active, true),
      ),
    });
    if (
      !peer ||
      !peer.domain ||
      namespaceId <= 0 ||
      peer.trustLevel === 'halted'
    )
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'peer is not eligible for Health',
      );
    await this.recognition.checkHealth(peer.domain, 'manual');
    const detail = await this.detail(peer.domain);
    if (
      detail.id !== namespaceId ||
      detail.rootPublicKey !== peer.rootPublicKey
    )
      throw new BusinessException(
        BusinessCode.FEDERATION_IDENTITY_MISMATCH,
        'peer identity changed during Health',
      );
    return detail;
  }

  async markContactSuccess(domain: string): Promise<void> {
    try {
      await this.recognition.markReachable(domain);
    } catch {
      // Reachability bookkeeping is secondary to the completed operation.
    }
    const now = Date.now();
    const last = this.lastSuccessSentAt.get(domain);
    if (
      last !== undefined &&
      now - last < FederationPeerLifecycle.LAST_SUCCESS_WINDOW_MS
    ) {
      return;
    }
    this.lastSuccessSentAt.set(domain, now);
    try {
      await this.database.db
        .update(tables.identityNamespace)
        .set({ lastSuccessAt: new Date(now) })
        .where(
          and(
            eq(tables.identityNamespace.domain, domain),
            or(
              isNull(tables.identityNamespace.lastSuccessAt),
              lt(
                tables.identityNamespace.lastSuccessAt,
                new Date(now - FederationPeerLifecycle.LAST_SUCCESS_WINDOW_MS),
              ),
            ),
          ),
        );
    } catch {
      // Best-effort liveness watermark — never break the caller's operation.
    }
  }

  isFatalCode(code: unknown): code is number {
    return [
      BusinessCode.FEDERATION_PEER_BLOCKED,
      BusinessCode.FEDERATION_IDENTITY_MISMATCH,
      BusinessCode.FEDERATION_PROTOCOL_VERSION_UNSUPPORTED,
    ].includes(code as BusinessCode);
  }

  isFatalPeerCode(code: unknown): code is number {
    return this.isFatalCode(code);
  }

  async markHalted(
    domain: string,
    code: number,
    message: string | undefined,
  ): Promise<void> {
    const reason = message ?? `peer returned fatal federation code ${code}`;
    await this.database.db
      .update(tables.identityNamespace)
      .set({
        trustLevel: 'halted',
        remoteServiceReachable: false,
        haltedAt: new Date(),
        haltCode: code,
        haltReason: reason.slice(0, 255),
      })
      .where(eq(tables.identityNamespace.domain, domain));
  }

  async markPeerHalted(
    domain: string,
    code: number,
    message: string | undefined,
  ): Promise<void> {
    await this.markHalted(domain, code, message);
  }

  async markBlocked(domain: string, note?: string): Promise<void> {
    const existing = await this.database.db.query.identityNamespace.findFirst({
      where: eq(tables.identityNamespace.domain, domain),
    });
    if (existing?.id === 0)
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'local identity is not a federation peer',
      );
    if (
      existing?.trustLevel === 'halted' &&
      existing.haltCode === BusinessCode.FEDERATION_PEER_BLOCKED
    ) {
      return;
    }
    if (!existing) return;
    const now = new Date();
    await this.database.db
      .update(tables.identityNamespace)
      .set({
        trustLevel: 'halted',
        haltedAt: now,
        haltCode: BusinessCode.FEDERATION_PEER_BLOCKED,
        haltReason: note ?? 'blocked by local policy',
      })
      .where(eq(tables.identityNamespace.id, existing.id));
  }

  async markUnblocked(domain: string): Promise<void> {
    const existing = await this.database.db.query.identityNamespace.findFirst({
      where: eq(tables.identityNamespace.domain, domain),
    });
    if (existing?.id === 0)
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'local identity is not a federation peer',
      );
    if (
      !existing ||
      existing.trustLevel !== 'halted' ||
      existing.haltCode !== BusinessCode.FEDERATION_PEER_BLOCKED
    ) {
      return;
    }
    const trustLevel = !existing.active
      ? 'unrecognized'
      : existing.localServiceAvailable
        ? !existing.peerAcceptanceConfirmed
          ? 'establishing'
          : existing.remoteServiceReachable
            ? 'available'
            : 'degraded'
        : 'unrecognized';
    await this.database.db
      .update(tables.identityNamespace)
      .set({
        trustLevel,
        haltedAt: null,
        haltCode: null,
        haltReason: null,
      })
      .where(eq(tables.identityNamespace.domain, domain));
  }

  /** Locally prepared peers still waiting for the peer's acceptance assertion. */
  async listRecoverablePeerDomains(): Promise<string[]> {
    const rows = await this.database.db.query.identityNamespace.findMany({
      where: and(
        eq(tables.identityNamespace.trustLevel, 'establishing'),
        eq(tables.identityNamespace.localServiceAvailable, true),
        eq(tables.identityNamespace.peerAcceptanceConfirmed, false),
      ),
      columns: { domain: true },
    });
    return rows
      .map((r) => r.domain)
      .filter((d): d is string => d !== null);
  }

  /** Fully recognized peers participating in startup reconciliation. */
  async listTrustedPeerDomains(): Promise<string[]> {
    const rows = await this.database.db.query.identityNamespace.findMany({
      where: and(
        inArray(tables.identityNamespace.trustLevel, ['available', 'degraded']),
        eq(tables.identityNamespace.localServiceAvailable, true),
        eq(tables.identityNamespace.peerAcceptanceConfirmed, true),
      ),
      columns: { domain: true },
    });
    return rows
      .map((row) => row.domain)
      .filter((d): d is string => d !== null);
  }

  async list(opts: {
    skip: number;
    take: number;
    search?: string;
    status?: string;
    namespaceId?: number;
  }) {
    const pausedIds = this.runtime.cooldownNamespaceIds();
    const statusCondition =
      opts.status === 'cooldown'
        ? and(
            eq(tables.identityNamespace.trustLevel, 'available'),
            pausedIds.length
              ? inArray(tables.identityNamespace.id, pausedIds)
              : sql`false`,
          )
        : opts.status === 'available'
          ? and(
              eq(tables.identityNamespace.trustLevel, 'available'),
              pausedIds.length
                ? notInArray(tables.identityNamespace.id, pausedIds)
                : undefined,
            )
          : opts.status
            ? eq(tables.identityNamespace.trustLevel, opts.status)
            : undefined;
    const where = and(
      gt(tables.identityNamespace.id, 0),
      ...(opts.search
        ? [ilike(tables.identityNamespace.domain, `%${opts.search}%`)]
        : []),
      statusCondition,
      ...(opts.namespaceId !== undefined
        ? [eq(tables.identityNamespace.id, opts.namespaceId)]
        : []),
    );
    const [list, total] = await Promise.all([
      this.database.db.query.identityNamespace.findMany({
        where,
        offset: opts.skip,
        limit: opts.take,
        orderBy: desc(tables.identityNamespace.createdAt),
      }),
      this.database.db
        .select({ value: count() })
        .from(tables.identityNamespace)
        .where(where)
        .then(([row]) => row.value),
    ]);
    return {
      list: await this.withFeedProgress(list),
      total,
    };
  }

  async detail(domain: string) {
    const peer = await this.database.db.query.identityNamespace.findFirst({
      where: and(
        eq(tables.identityNamespace.domain, domain),
        gt(tables.identityNamespace.id, 0),
      ),
      orderBy: [
        desc(tables.identityNamespace.active),
        desc(tables.identityNamespace.id),
      ],
    });
    if (!peer || peer.id === 0)
      throw new BusinessException(BusinessCode.NOT_FOUND, 'peer not found');
    return (await this.withFeedProgress([peer]))[0];
  }

  private async withFeedProgress<
    T extends typeof tables.identityNamespace.$inferSelect,
  >(peers: T[]) {
    if (peers.length === 0) return [];
    const ids = peers.map((peer) => peer.id);
    const [states, receipts] = await Promise.all([
      this.database.db.query.federationFeedState.findMany({
        where: inArray(tables.federationFeedState.namespaceId, ids),
      }),
      this.database.db.query.federationFeedHeadReceipt.findMany({
        where: inArray(tables.federationFeedHeadReceipt.namespaceId, ids),
      }),
    ]);
    const stateById = new Map(
      states.map((state) => [state.namespaceId, state]),
    );
    const receiptById = new Map(
      receipts.map((receipt) => [receipt.namespaceId, receipt]),
    );
    return peers.map((peer) => {
      const progress = stateById.get(peer.id);
      if (!progress) throw new Error(`peer ${peer.id} has no feed state`);
      return {
        ...peer,
        cooldown: this.runtime.getCooldown(peer.id),
        feedProgress: {
          namespaceId: peer.id,
          lastHandshakeAt: progress.lastHandshakeAt,
          latestHealthCheck: progress.latestHealthCheck,
          outboundStateFeedEndId: progress.outboundStateFeedEndId,
          inboundStateFeedPulledThrough: progress.inboundStateFeedPulledThrough,
          stateFeedSourceGeneratedAt: progress.stateFeedSourceGeneratedAt,
          profileNamespaceFeedSourceGeneratedAt:
            progress.profileNamespaceFeedSourceGeneratedAt,
          inboundProfileNamespaceFeedPulledThrough:
            progress.inboundProfileNamespaceFeedPulledThrough,
        },
        latestFeedHeadReceipt: receiptById.get(peer.id) ?? null,
      };
    });
  }

  async manuallyRecoverPinnedIdentity(
    peerDomain: string,
    confirmDomain: string,
  ): Promise<{
    domain: string;
    trustLevel: 'unrecognized' | 'establishing' | 'degraded';
  }> {
    const domain = peerDomain.trim().toLowerCase().replace(/\.+$/, '');
    if (confirmDomain.trim().toLowerCase().replace(/\.+$/, '') !== domain) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'confirmDomain must exactly match the peer domain',
        HttpStatus.BAD_REQUEST,
      );
    }
    const [peer] = await this.database.db
      .select({
        trustLevel: tables.identityNamespace.trustLevel,
        haltCode: tables.identityNamespace.haltCode,
        id: tables.identityNamespace.id,
        rootPublicKey: tables.identityNamespace.rootPublicKey,
      })
      .from(tables.identityNamespace)
      .where(eq(tables.identityNamespace.domain, domain))
      .limit(1);
    if (
      peer?.trustLevel !== 'halted' ||
      peer.haltCode !== BusinessCode.FEDERATION_IDENTITY_MISMATCH ||
      peer.id === null ||
      !peer.rootPublicKey
    ) {
      throw new BusinessException(
        BusinessCode.FEDERATION_PEER_IDENTITY_LOST,
        `${domain} is not an idle identity-mismatch halted peer with complete pinned evidence`,
        HttpStatus.CONFLICT,
      );
    }

    this.discovery.invalidateBase(domain);
    const doc = await this.discovery.fetchDiscoveryDocument(domain);
    const publishedKey = doc.keys[0];
    // The original pinned identity returned when the fetched group still
    // contains the pinned root (a rotation whose predecessor entry is still
    // published also satisfies this and resolves through review, not reset).
    const originalIdentityReturned =
      selectFederationProtocolVersion(doc.protocolVersions) ===
        FEDERATION_PROTOCOL_VERSION &&
      doc.roots.some((entry) => entry.ed25519 === peer.rootPublicKey);
    if (!originalIdentityReturned || !publishedKey) {
      throw new BusinessException(
        BusinessCode.FEDERATION_IDENTITY_MISMATCH,
        `${domain} still does not present the original pinned identity`,
        HttpStatus.CONFLICT,
      );
    }

    await this.discovery.cacheDocument(domain, peer.id, doc);
    const trustLevel = await this.database.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({
          trustLevel: tables.identityNamespace.trustLevel,
          haltCode: tables.identityNamespace.haltCode,
          id: tables.identityNamespace.id,
          localServiceAvailable: tables.identityNamespace.localServiceAvailable,
          peerAcceptanceConfirmed:
            tables.identityNamespace.peerAcceptanceConfirmed,
        })
        .from(tables.identityNamespace)
        .where(eq(tables.identityNamespace.domain, domain))
        .for('no key update')
        .limit(1);
      if (
        locked?.trustLevel !== 'halted' ||
        locked.haltCode !== BusinessCode.FEDERATION_IDENTITY_MISMATCH ||
        locked.id !== peer.id
      ) {
        throw new BusinessException(
          BusinessCode.FEDERATION_IDENTITY_MISMATCH,
          `${domain} pinned identity changed during recovery`,
          HttpStatus.CONFLICT,
        );
      }
      const trustLevel = !locked.localServiceAvailable
        ? 'unrecognized'
        : locked.peerAcceptanceConfirmed
          ? 'degraded'
          : 'establishing';
      await tx
        .update(tables.identityNamespace)
        .set({
          trustLevel,
          remoteServiceReachable: false,
          haltedAt: null,
          haltCode: null,
          haltReason: null,
          degradedAt: null,
          degradationReason: null,
          lastSuccessAt: new Date(),
        })
        .where(eq(tables.identityNamespace.domain, domain));
      return trustLevel;
    });
    return { domain, trustLevel };
  }
}
