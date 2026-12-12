import type { Observable } from 'rxjs';
import type { MessagePublicationReceipt } from '../../../../shared/message-publication';
import type { SendingTask } from './thread-send-outbox.service';

/** Opaque stable admission-order cursor, not a message seq or an array offset. */
export type FailedSendCursor = string;

export interface FailedSendPage {
  readonly items: readonly SendingTask[];
  readonly before: FailedSendCursor | null;
  readonly hasMore: boolean;
}

/** Events are account-scoped and must not be reconstructed from coalesced signals. */
export type SendOutboxEvent =
  | { readonly kind: 'snapshot'; readonly active: readonly SendingTask[] }
  | { readonly kind: 'upsert'; readonly task: SendingTask }
  | { readonly kind: 'published'; readonly receipt: MessagePublicationReceipt }
  | { readonly kind: 'removed'; readonly clientMessageId: string }
  | { readonly kind: 'reset' };

export interface SendOutboxCounts {
  readonly sending: number;
  readonly failed: number;
}

/** Target contract; ThreadSendOutbox does not implement this interface yet. */
export interface SendOutboxObservation {
  /** Independent of detail pagination. Hydrate failures during account startup.
   * A retry retains its failure membership until success; retry failure must not
   * increment it again. Sending and failed counts may overlap during that retry.
   * Emit an initialized snapshot then updates; reset on account replacement. */
  observeCounts(threadId: number): Observable<SendOutboxCounts>;

  /** Subscribe before querying. First emit current in-flight tasks, then every
   * transition/progress/publication/removal, including failures entering history.
   * Unsubscription stops observation only, never task execution. Account changes
   * reset consumers; old-account work cannot publish into the next account. */
  observeThread(threadId: number): Observable<SendOutboxEvent>;

  /** Failed tasks only, newest admission first. Exclude current in-flight tasks
   * and terminal publications awaiting local deletion. Retry retains task identity.
   * Query completion must be rejected when its captured account is superseded. */
  queryFailed(params: {
    readonly threadId: number;
    readonly before?: FailedSendCursor;
    readonly take: number;
  }): Promise<FailedSendPage>;
}

// TODO: Add a durable, stable admission-order coordinate and matching cursor/index
// support to browser and native storage. Existing records have no chronological
// coordinate; define migration explicitly rather than inventing creation times from
// UUID order. Never implement pagination by loading all tasks and slicing in memory.
// Keep durable admission before execution and preserve restart/retry/file ownership.
// Consumers merge by clientMessageId: live changes since query start override page
// rows, including removals/publications that prevent stale results resurrecting tasks.
// Keep this merge state local to the consumer, not a shared presentation service.
// Chatbox submits events as changes and retains its applied sending state; publication
// seq is compared with knownLatestItemSeq, excluding queued latest-message facts.
// 3dot and conversation bio previews observe counts without querying task pages.
// Preview sending indicators follow sending facts, never active-chat visibility.
// TODO: Define count readiness, explicit failed-task deletion and retry membership
// transitions without loading every task into a presentation cache.
// Remove SendingTaskPresentation after migrating its consumers to these capabilities;
// do not replace it with a facade or rebuild lossless transitions from signal effects.
