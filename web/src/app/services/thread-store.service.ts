import { inject, Injectable } from '@angular/core';
import { WebdbService } from './webdb.service';

/** Shared conversation database capabilities. Storage owns transactions and
 * account isolation. No list signals, profile consumers, HELLO/feed orchestration,
 * connection recovery, active selection or notification relay belongs here. */
@Injectable({ providedIn: 'root' })
export class ThreadRepository {
  private readonly database = inject(WebdbService);

  /** Committed database invalidations, not a renderer-owned feed scheduler. */
  readonly groupMetaCommitted$ = this.database.groupMetaCommitted$;
  readonly stateFeedCommitted$ = this.database.stateFeedCommitted$;
  readonly profileWake$ = this.database.profileWake$;

  getThreads(): ReturnType<WebdbService['getThreads']> {
    return this.database.getThreads();
  }

  /** Existing local feed cursor contract; this reads committed data only and
   * never starts a network drain or creates a second durable cursor. */
  readThreadFeedChanges(request: Parameters<WebdbService['readThreadFeedChanges']>[0]): ReturnType<WebdbService['readThreadFeedChanges']> {
    return this.database.readThreadFeedChanges(request);
  }

  async readCommittedFeedId(): Promise<number> {
    const state = await this.database.readAccountState();
    return state.threadFeedCursor ?? 0;
  }

  projectThreadAttention(
    ...args: Parameters<WebdbService['projectThreadAttention']>
  ): ReturnType<WebdbService['projectThreadAttention']> {
    return this.database.projectThreadAttention(...args);
  }

}
