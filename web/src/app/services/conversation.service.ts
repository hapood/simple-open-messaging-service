import { computed, inject, Injectable, signal } from '@angular/core';
import type { ConversationItem } from './model';
import { ConversationLoadStatus } from './conversation-load-status';
import { ThreadRepository } from './thread-store.service';

/** Shared conversation facts. Navigation, active ownership and per-view unread
 * placement belong to their consumers, never to this service. */
@Injectable({ providedIn: 'root' })
export class ConversationService {
  private readonly repository = inject(ThreadRepository);

  private readonly itemState = signal<ConversationItem[]>([]);
  readonly items = this.itemState.asReadonly();
  private readonly loadState = signal<ConversationLoadStatus>('LOADING');
  readonly status = this.loadState.asReadonly();
  private readonly errorState = signal('');
  readonly error = this.errorState.asReadonly();
  private readonly readyState = signal(false);
  readonly navigationReady = this.readyState.asReadonly();

  /** TODO: Cache paint and committed-state projection belong here. Subscribe before
   * reading repository snapshots, protect account/binding generations and avoid
   * letting a late cache read overwrite newer committed facts. Initialization
   * absence is not removal. Profile resolution stays in existing profile services.
   * No HELLO/network restart or duplicate feed scheduler in this method. */
  load(): Promise<void> {
    return Promise.reject(new Error('TODO: initialize conversation projection'));
  }

  /** Create once per consumer. This is current state, not an event stream:
   * callers must not use an effect on this selector to reconstruct every seq event. */
  selectThread(threadId: number) {
    return computed(() =>
      this.items().find((item) => item.threadId === threadId),
    );
  }

  // TODO: Connect the existing Webdb threadFeedCommitted$ notifications to this
  // conversation projection (browser worker commits and native commit bridge).
  // Command success or a returned threadId does not prove local synchronization;
  // expose conversations from committed facts, never synthesize one from a response.
  // Defer post-request interaction design: navigation owns opening by identity and
  // handling a conversation that is not yet available, including user-facing errors.
  // Buttons must not subscribe to database commits or restart synchronization.

  // TODO: Add a binding-scoped observation capability after auditing the repository
  // notification payload. Subscribe before source initialization and deliver initial
  // state without a read/subscribe race. Distinguish loading/absent from explicit
  // conversation removal; temporary absence must not trigger host teardown.
  // Deliver blocked changes with high priority, explicit removal/teardown facts,
  // and every received latest seq paired with its exact author (not preview author).
  // Do not reconstruct an event history from coalesced item signals, infer missing
  // seqs, duplicate the repository projection or add a second global event relay.
  // Consumer abort stops only that subscription, not shared feed synchronization.

  // TODO: Add immediate read reporting using existing local cursor advancement and
  // server submission semantics. No dwell timer, flush/reset or display-boundary
  // cache. Initial unread positioning is derived without retaining per-view state:
  // use the effective read cursor (server/local reconciliation), not latest minus
  // unreadCount because unreadCount excludes self messages. Preserve the no-cursor
  // initial-position case and suppress divider when no unread remains. Legacy
  // submission committed local progress before userService.markRead; audit retry
  // behavior rather than silently losing a failed server report.

  // TODO: Integrate server-authoritative conversation commands in a later backend
  // audit: mute/pin/block, alias, group metadata and announcement/application read.
  // UI keeps busy/error state only; apply confirmed state through the normal feed,
  // not optimistic list edits, local database patches or reconnect compensation.
  // Audit publication and consumption for each command, including asynchronous task
  // completion: PENDING is admission, not the resulting conversation state.
  // Conversation delete/hide requires an explicit server contract and synchronized
  // removal/visibility facts. Closing a tab, blocking or leaving a group is not
  // permission to delete local conversation/history rows. Keep drafts, outbox and
  // read-progress semantics separate from this optimistic-metadata cleanup.
  // Preserve permission/error semantics and feed reconciliation. Do not copy unused
  // legacy wrappers wholesale, import ConversationListService, expose open/close or
  // activeThreadId, or add refreshAfterMutation/global reconnect compensation.
}
