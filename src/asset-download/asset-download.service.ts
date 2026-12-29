import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import { assetDownload } from '../database/schema.js';
import { DownloadSpeed } from '../common/download-speed.js';

type AssetDownloadRow = typeof assetDownload.$inferSelect;

/** What the physical download task produced once it finished. Page fetches have no artifact. */
export interface StagedArtifact {
  /** sha256 of the processed bytes; null when the fetch stages no file (link-page). */
  digest: string | null;
  /** Staging file name (cas/tmp/<tmpKey>.part) when bytes were staged. */
  tmpKey?: string;
  /** Staged byte count. */
  bytes?: number;
}

/** Progress snapshot for one in-flight download; absent until the task reports bytes. */
export interface AssetDownloadProgress {
  received: number;
  total: number | null;
  bytesPerSecond: number;
}

/**
 * Coordinates server-side downloads through the AssetDownload table. Concurrency model:
 *
 * - Claim: `INSERT ... ON CONFLICT (request_key) DO NOTHING` is the atomic single-writer
 *   claim — no in-memory per-digest mutex. The loser joins the winner's in-flight promise.
 * - Reuse: a row already STAGED or LANDED with a digest answers immediately within the
 *   process lifetime. Only LANDED survives a restart durably (the CAS shard is permanent);
 *   the restart sweep demotes STAGED too, because a STAGED row blindly trusts its tmp file
 *   and a missing file would otherwise poison that request key forever.
 *   Page rows (digest null) always re-execute; their memoization is the caller's card cache.
 * - Landing: the send path promotes STAGED artifacts into the CAS (landStagedGenerated) and
 *   records the LANDED terminal state here — the durable boundary the future database-driven
 *   cleanup will use (LANDED staging files are removable; STAGED ones are not).
 * - Takeover: FAILED rows, and rows whose claim went stale (crashed process), restart.
 *   Resuming bytes is pointless for these single-shot fetches.
 * - Restart sweep: onModuleInit marks every PENDING/DOWNLOADING row FAILED — in-flight
 *   state died with the process, so the durable rows must not promise progress.
 * - Limits: global + per-host concurrency caps mirror the federation download scheduler
 *   (the analogue of its global/per-peer gates). The queue key is the initiating URL's
 *   host; redirect targets are pinned by the SSRF fetcher, not by this limiter.
 * - Progress: byte callbacks feed a DownloadSpeed meter per in-flight download; callers
 *   poll the snapshot, so their cadence is the notification throttle.
 *
 * Single-process assumption: this service assumes one API process owns the staging
 * directory, exactly like the upload-side coordination does.
 */
@Injectable()
export class AssetDownloadService implements OnModuleInit {
  private readonly logger = new Logger(AssetDownloadService.name);

  /** A claim still un-staled past this age belongs to a dead process. */
  private static readonly STALE_CLAIM_MS = 2 * 60 * 1000;
  private static readonly GLOBAL_LIMIT = 10;
  private static readonly PER_HOST_LIMIT = 2;

  private active = 0;
  private readonly activeByHost = new Map<string, number>();
  private readonly waiters: Array<() => void> = [];
  private readonly inFlight = new Map<string, InFlight>();

  constructor(private readonly database: DatabaseService) {}

  /** Restart sweep: in-flight state is memory-only and died with the process. LANDED is the
   *  only durable state (its artifact lives in the CAS shard tree); STAGED is demoted with the
   *  in-flight states so a missing staging file can never poison a request key. Resuming bytes
   *  is pointless for these single-shot fetches — the next claim restarts the download. */
  async onModuleInit(): Promise<void> {
    await this.database.db
      .update(assetDownload)
      .set({
        status: 'FAILED',
        errorReason: 'aborted by restart',
        updatedAt: new Date(),
      })
      .where(
        inArray(assetDownload.status, ['PENDING', 'DOWNLOADING', 'STAGED']),
      );
  }

  /**
   * Run (or join) the physical download for one request key. The task is
   * domain-owned: it fetches, transforms and stages, calling `report` with raw
   * byte progress. Every caller — winner or joiner — receives the same result,
   * so coalesced callers never re-fetch. Settled STAGED artifacts with a digest
   * are returned from the row without invoking the task.
   */
  async run(
    requestKey: string,
    kind: string,
    sourceUrl: string,
    task: (
      report: (received: number, total: number | null) => void,
    ) => Promise<StagedArtifact>,
  ): Promise<StagedArtifact> {
    const join = async (handle: InFlight): Promise<StagedArtifact> => {
      handle.consumers++;
      try {
        return await handle.promise;
      } finally {
        handle.consumers--;
      }
    };

    const existing = this.inFlight.get(requestKey);
    if (existing) return join(existing);

    const row = await this.claim(requestKey, kind, sourceUrl);
    if (settledWithDigest(row)) {
      return artifactOf(row);
    }
    // Lost the create race while claiming: join the winner instead of running twice.
    const raced = this.inFlight.get(requestKey);
    if (raced) return join(raced);

    const handle: InFlight = {
      rowId: row.id,
      speed: new DownloadSpeed(),
      received: 0,
      total: null,
      reported: false,
      consumers: 1,
      promise: null!,
    };
    handle.promise = this.execute(requestKey, row, handle, task);
    this.inFlight.set(requestKey, handle);
    return handle.promise;
  }

  /** Live progress of the in-flight download for a request key, if any. */
  progress(requestKey: string): AssetDownloadProgress | undefined {
    const handle = this.inFlight.get(requestKey);
    if (!handle || !handle.reported) return undefined;
    return {
      received: handle.received,
      total: handle.total,
      bytesPerSecond: handle.speed.value(),
    };
  }

  /** Look up the row recorded for a request key (any status). */
  async find(requestKey: string): Promise<AssetDownloadRow | undefined> {
    return this.database.db.query.assetDownload.findFirst({
      where: eq(assetDownload.requestKey, requestKey),
    });
  }

  /** Record the send-time promotion of a staged artifact into the CAS. Idempotent; the
   *  physical landing itself is the caller's (UploadService.landStagedGenerated). */
  async markLanded(digest: string): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('invalid CAS digest');
    await this.database.db
      .update(assetDownload)
      .set({ status: 'LANDED', updatedAt: new Date() })
      .where(
        and(
          eq(assetDownload.digest, digest),
          eq(assetDownload.status, 'STAGED'),
        ),
      );
  }

  private async execute(
    requestKey: string,
    row: AssetDownloadRow,
    handle: InFlight,
    task: (
      report: (received: number, total: number | null) => void,
    ) => Promise<StagedArtifact>,
  ): Promise<StagedArtifact> {
    const host = safeHost(row.sourceUrl);
    await this.acquire(host);
    try {
      await this.transition(row.id, 'DOWNLOADING');
      const artifact = await task((received, total) => {
        handle.received = received;
        handle.total = total;
        handle.reported = true;
        handle.speed.report(received);
      });
      await this.database.db
        .update(assetDownload)
        .set({
          status: 'STAGED',
          digest: artifact.digest,
          ...(artifact.tmpKey !== undefined ? { tmpKey: artifact.tmpKey } : {}),
          ...(artifact.bytes !== undefined
            ? { bytes: BigInt(artifact.bytes) }
            : {}),
          errorReason: null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(assetDownload.id, row.id));
      return artifact;
    } catch (error) {
      await this.transition(
        row.id,
        'FAILED',
        error instanceof Error ? error.message : String(error),
      ).catch((markError: unknown) => {
        this.logger.error(
          'asset download failure could not be recorded',
          markError,
        );
      });
      throw error;
    } finally {
      this.release(host);
      if (this.inFlight.get(requestKey) === handle) {
        this.inFlight.delete(requestKey);
      }
    }
  }

  /** Insert is the atomic claim; a conflict means joining an existing row, taking
   *  over a failed one, or reviving a stale claim (crashed process). */
  private async claim(
    requestKey: string,
    kind: string,
    sourceUrl: string,
  ): Promise<AssetDownloadRow> {
    const inserted = await this.database.db
      .insert(assetDownload)
      .values({ requestKey, kind, sourceUrl })
      .onConflictDoNothing({ target: assetDownload.requestKey })
      .returning();
    if (inserted[0]) return inserted[0];

    const staleBefore = new Date(
      Date.now() - AssetDownloadService.STALE_CLAIM_MS,
    );
    const taken = await this.database.db
      .update(assetDownload)
      .set({ status: 'PENDING', errorReason: null, updatedAt: new Date() })
      .where(
        and(
          eq(assetDownload.requestKey, requestKey),
          // Settled rows (STAGED/LANDED) never go stale: their artifacts are reusable.
          sql`((${assetDownload.status} = 'FAILED') OR (${assetDownload.status} IN ('PENDING','DOWNLOADING') AND ${assetDownload.updatedAt} < ${staleBefore}))`,
        ),
      )
      .returning();
    if (taken[0]) return taken[0];

    const existing = await this.find(requestKey);
    if (!existing) throw new Error('asset download claim vanished');
    return existing;
  }

  private async transition(
    id: bigint,
    status: 'DOWNLOADING' | 'FAILED',
    reason?: string,
  ): Promise<void> {
    await this.database.db
      .update(assetDownload)
      .set({
        status,
        ...(status === 'FAILED' && reason !== undefined
          ? { errorReason: reason.slice(0, 255) }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(assetDownload.id, id));
  }

  /** Global + per-host admission, mirroring the federation scheduler's dual gate. */
  private async acquire(host: string): Promise<void> {
    for (;;) {
      if (
        this.active < AssetDownloadService.GLOBAL_LIMIT &&
        (this.activeByHost.get(host) ?? 0) < AssetDownloadService.PER_HOST_LIMIT
      ) {
        this.active++;
        this.activeByHost.set(host, (this.activeByHost.get(host) ?? 0) + 1);
        return;
      }
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  private release(host: string): void {
    this.active--;
    const perHost = (this.activeByHost.get(host) ?? 1) - 1;
    if (perHost > 0) this.activeByHost.set(host, perHost);
    else this.activeByHost.delete(host);
    while (
      this.waiters.length > 0 &&
      this.active < AssetDownloadService.GLOBAL_LIMIT
    ) {
      this.waiters.shift()!();
    }
  }
}

interface InFlight {
  rowId: bigint;
  speed: DownloadSpeed;
  received: number;
  total: number | null;
  reported: boolean;
  consumers: number;
  promise: Promise<StagedArtifact>;
}

function settledWithDigest(row: AssetDownloadRow): boolean {
  return (
    row.digest !== null && (row.status === 'STAGED' || row.status === 'LANDED')
  );
}

function artifactOf(row: AssetDownloadRow): StagedArtifact {
  return {
    digest: row.digest,
    ...(settledWithDigest(row)
      ? {
          tmpKey: row.tmpKey,
          ...(row.bytes !== null ? { bytes: Number(row.bytes) } : {}),
        }
      : {}),
  };
}

function safeHost(sourceUrl: string): string {
  try {
    return new URL(sourceUrl).hostname || 'unknown';
  } catch {
    return 'unknown';
  }
}
