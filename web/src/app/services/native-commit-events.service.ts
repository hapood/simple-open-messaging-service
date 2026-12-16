import { inject, Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import type { StandardMessage } from './realtime-transport';
import { SessionLifecycleService } from './session-lifecycle.service';
import type { LoginSessionId } from './session/session-identity';
import type { CommittedThreadFeed } from './committed-feed-contract';
import type { GroupMetaCommitPatch } from './group-meta-model';

const COMMIT_EVENT_NAMES = [
  'LOCAL_MESSAGE_DB_COMMITTED',
  'LOCAL_THREAD_FEED_COMMITTED',
  'LOCAL_STATE_FEED_COMMITTED',
  'LOCAL_GROUP_META_COMMITTED',
  'LOCAL_TOMBSTONE_COMMITTED',
] as const;
const COMMIT_EVENTS = new Set<string>(COMMIT_EVENT_NAMES);

interface CommitPayloads {
  LOCAL_MESSAGE_DB_COMMITTED: { userId: number; threadId: number };
  LOCAL_THREAD_FEED_COMMITTED: CommittedThreadFeed;
  LOCAL_STATE_FEED_COMMITTED: { userId: number };
  LOCAL_GROUP_META_COMMITTED: { userId: number; threadIds: number[]; patches: GroupMetaCommitPatch[] };
  LOCAL_TOMBSTONE_COMMITTED: {
    userId: number;
    threadId: number;
    tombstones: Array<{ seq: number; type: 'USER_RETRACTION' | 'MODERATION_REMOVAL' }>;
  };
}

export type NativeCommitEvent = {
  [K in keyof CommitPayloads]: Omit<StandardMessage, 'event' | 'data' | 'loginSessionId'> & {
    event: K;
    data: CommitPayloads[K];
    loginSessionId: LoginSessionId;
  }
}[keyof CommitPayloads];

function isCommitEvent(event: string): event is NativeCommitEvent['event'] {
  return COMMIT_EVENTS.has(event);
}

/** Native executor completion port, independent of connection/authentication orchestration.
 * UUID admission at delivery prevents a queued old completion from entering a successor login. */
@Injectable({ providedIn: 'root' })
export class NativeCommitEventsService {
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly committed = new Subject<NativeCommitEvent>();
  readonly committed$ = this.committed.asObservable();

  publish(message: StandardMessage): void {
    const { event } = message;
    const sessionId = this.lifecycle.capture().sessionId;
    if (
      isCommitEvent(event) &&
      sessionId !== null &&
      message.loginSessionId === sessionId
    ) {
      // The native executor owns this internal wire contract. Narrow once at
      // ingress; consumers use the event discriminator, never optional payloads.
      this.committed.next({ ...message, event, loginSessionId: sessionId } as NativeCommitEvent);
    }
  }
}
