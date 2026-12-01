import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { BusinessCode } from '../common/business-code.js';
import { DatabaseService } from '../database/database.service.js';
import {
  identityNamespace,
  federationFeedState,
  profileNamespace,
} from '../database/schema.js';
import { S2sResponseError } from './federation-errors.js';
import { FederationPeerHttp } from './federation-peer-http.js';
import { FederationThreadAccessService } from './federation-thread-access.service.js';
import { FederationTrustedPeerClient } from './federation-trusted-peer-client.service.js';
import { SseService } from '../gateway/sse.service.js';
import {
  ProfileNamespaceFeedService,
  type ProfileNamespaceBindings,
} from './profile-namespace-feed.service.js';
import { assertProfileNamespaceBindings } from './profile-namespace-wire.js';
import { TrailingSingleFlight } from '../../shared/trailing-single-flight.js';
import type {
  NamespaceStatus,
  ProfileNamespacePair,
} from './profile-namespace.service.js';

const STALE_FETCH_MAX_ATTEMPTS = 3;

/** Outbound ProfileNamespace refresh engine: per-(publisher, nsid)
 *  coalesced background refreshes with the stale-response guard. This is the
 *  only network caller of the local cache — the cache store itself
 *  (ProfileNamespaceService) answers from local rows exclusively, which
 *  keeps the provider import graph acyclic. Avatar-request-shaped:
 *  coalescing per pair, in-flight deduplication, no business locks. */
@Injectable()
export class ProfileNamespaceRefreshService {
  private readonly logger = new Logger(ProfileNamespaceRefreshService.name);
  /** Per-pair refresh schedulers: joins concurrent triggers (max
   *  triggerFeedId) and runs one trailing refresh so a higher counter that
   *  lands mid-refresh is still observed without waiting for the next
   *  external wake. Entries are retired once a sequence settles. */
  private readonly refreshFlights = new Map<
    string,
    TrailingSingleFlight<bigint>
  >();

  constructor(
    private readonly database: DatabaseService,
    private readonly peerHttp: FederationPeerHttp,
    private readonly trustedPeers: FederationTrustedPeerClient,
    private readonly threadAccess: FederationThreadAccessService,
    private readonly feed: ProfileNamespaceFeedService,
    private readonly sse: SseService,
  ) {}

  /** Create or join fetch work for a client demand. Repeated demands join an
   * active prefetch without queuing redundant trailing rounds. The observed
   * publisher cursor bounds a new fetch even if an earlier prefetch was lost. */
  async fetch(pair: ProfileNamespacePair): Promise<void> {
    const key = this.pairKey(pair);
    if (this.refreshFlights.get(key)?.running) return;
    const [publisher] = await this.database.db
      .select({
        pulledThrough:
          federationFeedState.inboundProfileNamespaceFeedPulledThrough,
      })
      .from(federationFeedState)
      .where(eq(federationFeedState.namespaceId, pair.publisherNamespaceId))
      .limit(1);
    if (!publisher)
      throw new Error(
        `publisher namespace ${pair.publisherNamespaceId} is unknown`,
      );
    // Another demand or prefetch may have started while the cursor was read.
    if (this.refreshFlights.get(key)?.running) return;
    this.scheduleRefresh(pair, publisher.pulledThrough);
  }

  /** Refreshes one cached pair. Direct rows (nsid 0) rewrite from the local
   *  authoritative IdentityNamespace row; third-party rows pull the
   *  publisher's bindings query with the stale-response guard. Fire-and-forget
   *  safe: every caller may race, only one fetch per pair runs at a time. */
  scheduleRefresh(pair: ProfileNamespacePair, triggerFeedId: bigint): void {
    const key = this.pairKey(pair);
    let flight = this.refreshFlights.get(key);
    if (!flight) {
      flight = new TrailingSingleFlight<bigint>(
        (id) =>
          this.refresh(pair, id).catch((error: unknown) => {
            this.logger.warn(
              `profile namespace refresh failed for (${pair.publisherNamespaceId}, ${pair.profileNamespaceId}): ${(error as Error).message}`,
            );
          }),
        (a, b) => (a > b ? a : b),
      );
      this.refreshFlights.set(key, flight);
    }
    const sequence = flight.trigger(triggerFeedId);
    void sequence.finally(() => {
      // Retire the entry only if no new round started meanwhile; a running
      // sequence keeps its entry (a later trigger must join, not fork).
      if (this.refreshFlights.get(key) === flight && !flight.running)
        this.refreshFlights.delete(key);
    });
  }

  private async refresh(
    pair: ProfileNamespacePair,
    triggerFeedId: bigint,
  ): Promise<void> {
    if (pair.profileNamespaceId === 0) {
      await this.refreshDirectRow(pair.publisherNamespaceId);
      return;
    }
    for (let attempt = 1; attempt <= STALE_FETCH_MAX_ATTEMPTS; attempt += 1) {
      const answer = await this.fetchBindings(
        pair.publisherNamespaceId,
        pair.profileNamespaceId,
      );
      // Stale guard: a response whose disclosed feed end is behind the
      // triggering feedId describes the pre-change bindings and must never
      // persist as current.
      const end = BigInt(answer.profileNamespaceFeedEndId);
      if (end < triggerFeedId) continue;
      // The converged binding is a client-visible change: record it and wake
      // devices, because the drain or demand that scheduled this refresh
      // already expired their copies (mirrors refreshDirectRow). Without the
      // change entry, a client that resolved during the stale window keeps
      // its expired row forever — nothing ever tells it to re-resolve.
      const changeId = await this.database.db.transaction(async (tx) => {
        await tx
          .insert(profileNamespace)
          .values({
            publisherNamespaceId: pair.publisherNamespaceId,
            profileNamespaceId: pair.profileNamespaceId,
            domain: answer.domain,
            rootPublicKey: answer.rootPublicKey,
            sourceGeneratedAt: answer.generatedAt,
            updateFeedId: end,
            expired: false,
            // Lifecycle is local state: new rows use the database default,
            // and refreshing remote bindings must not overwrite it.
          })
          .onConflictDoUpdate({
            target: [
              profileNamespace.publisherNamespaceId,
              profileNamespace.profileNamespaceId,
            ],
            set: {
              domain: answer.domain,
              rootPublicKey: answer.rootPublicKey,
              sourceGeneratedAt: answer.generatedAt,
              updateFeedId: end,
              expired: false,
            },
          });
        return this.feed.recordClientChangeInTx(tx, pair);
      });
      this.sse.notifyProfileNamespaceChange(changeId);
      return;
    }
    throw new Error(
      `publisher kept serving bindings behind trigger ${triggerFeedId.toString()}`,
    );
  }

  private async refreshDirectRow(publisherNamespaceId: number): Promise<void> {
    const [row] = await this.database.db
      .select({
        domain: identityNamespace.domain,
        rootPublicKey: identityNamespace.rootPublicKey,
        retiredAt: identityNamespace.retiredAt,
        active: identityNamespace.active,
        pulledThrough:
          federationFeedState.inboundProfileNamespaceFeedPulledThrough,
      })
      .from(identityNamespace)
      .innerJoin(
        federationFeedState,
        eq(federationFeedState.namespaceId, identityNamespace.id),
      )
      .where(eq(identityNamespace.id, publisherNamespaceId))
      .limit(1);
    if (!row || row.rootPublicKey === null)
      throw new Error(
        `publisher namespace ${publisherNamespaceId} has no authoritative binding`,
      );
    // A reset-retired publisher converges to ARCHIVED with its retained
    // bindings — the identity is gone but historical references keep
    // rendering the last-known domain. Lifecycle comes from our registry,
    // never from the remote bindings response.
    const status: NamespaceStatus =
      row.active && row.retiredAt === null ? 'ACTIVE' : 'ARCHIVED';
    // updateFeedId aligns with the drain progress we have already applied, so
    // feed entries at or below it never re-expire this row. The converged
    // binding is a client-visible change: record it and wake devices, since
    // the drain that scheduled this refresh already expired their copies.
    const changeId = await this.database.db.transaction(async (tx) => {
      await tx
        .insert(profileNamespace)
        .values({
          publisherNamespaceId,
          profileNamespaceId: 0,
          domain: row.domain,
          rootPublicKey: row.rootPublicKey,
          updateFeedId: row.pulledThrough,
          expired: false,
          status,
        })
        .onConflictDoUpdate({
          target: [
            profileNamespace.publisherNamespaceId,
            profileNamespace.profileNamespaceId,
          ],
          set: {
            domain: row.domain,
            rootPublicKey: row.rootPublicKey,
            // Local verified bindings have no publisher version timestamp.
            sourceGeneratedAt: 0,
            updateFeedId: row.pulledThrough,
            expired: false,
            status,
          },
        });
      return this.feed.recordClientChangeInTx(tx, {
        publisherNamespaceId,
        profileNamespaceId: 0,
      });
    });
    this.sse.notifyProfileNamespaceChange(changeId);
  }

  private async fetchBindings(
    publisherNamespaceId: number,
    nsid: number,
  ): Promise<ProfileNamespaceBindings> {
    const [publisher] = await this.database.db
      .select({ domain: identityNamespace.domain })
      .from(identityNamespace)
      .where(eq(identityNamespace.id, publisherNamespaceId))
      .limit(1);
    if (!publisher || !publisher.domain)
      throw new Error(`publisher namespace ${publisherNamespaceId} is unknown`);
    const context = await this.threadAccess.capturePeerResponseToken(
      publisher.domain,
    );
    try {
      const answer = await this.trustedPeers.run(context.domain, () =>
        this.peerHttp.get<ProfileNamespaceBindings>(
          `/somfp/v1/profile-namespaces/${nsid}`,
          context.domain,
          64 * 1024,
        ),
      );
      assertProfileNamespaceBindings(answer);
      return answer;
    } catch (error) {
      if (
        error instanceof S2sResponseError &&
        error.code === BusinessCode.NOT_FOUND
      ) {
        // A retired or unknown nsid stays a tomb: the identity is dead and
        // the expired marker keeps clients on the fallback rendering.
        throw new Error(`nsid ${nsid} is not bound at the publisher`);
      }
      throw error;
    }
  }

  private pairKey(pair: ProfileNamespacePair): string {
    return JSON.stringify([pair.publisherNamespaceId, pair.profileNamespaceId]);
  }
}
