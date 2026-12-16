import { DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { SessionLifecycleService } from './session-lifecycle.service';
import { WebdbStorage } from './webdb-storage';
import { NativeCommitEventsService } from './native-commit-events.service';

/**
 * Tauri (desktop + Android) `WebdbStorage` specialization.
 *
 * The Rust SSE supervisor (`src-tauri/src/sse.rs`) and the native database
 * (`src-tauri/src/native_db`) are the feed/DB execution layer — a peer of the
 * browser's `state-feed-db.worker`, not something the web shell drives through a
 * Worker. This class therefore:
 *
 *  - Never creates a `state-feed-db.worker` under Tauri.
 *  - Subscribes to the native executor completion port and forwards Rust's local
 *    completion events (`LOCAL_THREAD_FEED_COMMITTED`,
 *    `LOCAL_STATE_FEED_COMMITTED`, `LOCAL_GROUP_META_COMMITTED`) into the same
 *    `*Committed$` Subjects the browser path drives from worker `postMessage`,
 *    so `ThreadStoreService` is platform-agnostic.
 *
 * Storage read/write methods (meta/threads/messages/profiles) stay inherited
 * from `WebdbStorage`; each already dispatches `isTauri() → tauriInvoke` vs
 * IndexedDB. They are thin per-method dispatches, not feed-execution logic, so
 * they do not belong in a worker.
 */
export class TauriWebdbStorage extends WebdbStorage {
  private readonly nativeCommits = inject(NativeCommitEventsService);
  private readonly destroyRef = inject(DestroyRef);

  constructor(lifecycle: SessionLifecycleService) {
    // No browser worker under Tauri: pass a factory that always returns null.
    super(() => null, lifecycle);
    // Rust → renderer local completions feed the same Subjects the browser
    // worker drives, keeping ThreadStoreService platform-agnostic.
    this.nativeCommits.committed$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((m) => {
        if (this.accountMaintenance || this.currentUserId === null) return;
        if (m.event === 'LOCAL_MESSAGE_DB_COMMITTED') {
          const data = m.data;
          if (data.userId === this.currentUserIdAsNumber())
            this.messageDbCommitted.next(data);
        } else if (m.event === 'LOCAL_THREAD_FEED_COMMITTED') {
          const data = m.data;
          if (data.userId === this.currentUserIdAsNumber())
            this.deliverThreadFeedCompletion(data);
        } else if (m.event === 'LOCAL_STATE_FEED_COMMITTED') {
          const data = m.data;
          if (data.userId === this.currentUserIdAsNumber())
            this.stateFeedCommitted.next({ userId: data.userId });
        } else if (m.event === 'LOCAL_GROUP_META_COMMITTED') {
          const data = m.data;
          if (data.userId === this.currentUserIdAsNumber())
            this.groupMetaCommitted.next(data);
        } else if (m.event === 'LOCAL_TOMBSTONE_COMMITTED') {
          const data = m.data;
          if (data.userId === this.currentUserIdAsNumber())
            this.tombstoneCommitted.next({
              threadId: data.threadId,
              deletions: data.tombstones,
            });
        }
      });
  }

  /** Numeric mirror of the inherited `currentUserId` (a string) for event
   *  filtering; Rust emits `userId` as a number. */
  private currentUserIdAsNumber(): number | undefined {
    return this.currentUserId === null ? undefined : Number(this.currentUserId);
  }

  /** Tauri never opens an IndexedDB handle: the Rust executor (SQLCipher) owns
   *  durable state. We still record the active user and publish `ready` so the
   *  rest of the renderer (which treats `WebdbStorage` uniformly) keeps working. */
  override async openExistingForUser(userId: string): Promise<null> {
    this.assertAppDataActive();
    ++this.cacheEpoch;
    this.currentUserId = userId;
    this.activateMessageLifetime();
    await this.initializeAccountState();
    this.assertAppDataActive();
    this.ready.set(true);
    return null;
  }

  override async recreateForUser(userId: string): Promise<null> {
    // Rust owns physical cleanup; a terminal renderer must not reinitialize it.
    if (this.appDataEnded) {
      await this.close();
      return null;
    }
    ++this.cacheEpoch;
    this.currentUserId = userId;
    this.activateMessageLifetime();
    await this.initializeAccountState();
    this.assertAppDataActive();
    this.ready.set(true);
    return null;
  }
}
