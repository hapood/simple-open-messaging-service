import { computed, DestroyRef, ErrorHandler, inject, Injectable, signal, type Signal } from '@angular/core';
import { filter, fromEvent, Subscription, takeUntil } from 'rxjs';
import { ConversationOperationState } from './conversation/operation-state';
import { ConversationFeedCompletions } from './conversation/feed-completions.service';
import { AppDataLifetime } from './app-data-lifetime.service';
import { SessionStateService } from './session-state.service';
import { compareThreadItems, mergeThreadItems } from './thread-list-order';
import type { GroupMetaCommitPatch } from './group-meta-model';
import { MemberProfileRepository } from './member-profile-store.service';
import type { ConversationItem, P2PConversationItem } from './model';
import { CONVERSATION_COMMANDS } from './conversation/conversation-commands.provider';
import type { AliasParams, BlockParams, MuteParams, PinParams, ReadParams } from './conversation/commands';

/** Consumer contract; relationship facts must be projected from authoritative data,
 * never inferred from the legacy conversationState field. */
export type PeerConversationFacts = Omit<P2PConversationItem, 'conversationState'> & {
  readonly relationshipStatus: 'normal' | 'blocked' | 'non-friend';
  /** Resolved presentation name; consumers must not recompute naming fallbacks. */
  readonly displayName: string;
};
import { ConversationLoadStatus } from './conversation-load-status';
import { ThreadRepository } from './thread-store.service';

/** Shared conversation facts. Navigation, active ownership and per-view unread
 * placement belong to their consumers, never to this service. */
@Injectable({ providedIn: 'root' })
export class ConversationService {
  private readonly repository = inject(ThreadRepository);
  private readonly feedCompletions = inject(ConversationFeedCompletions);
  private readonly commands = inject(CONVERSATION_COMMANDS);

  private readonly operations = new ConversationOperationState();
  readonly operationEvents$ = this.operations.events$;

  setAlias(params: AliasParams) {
    return this.operations.track(params.threadId, 'alias', params.alias, () => this.commands.setAlias(params));
  }

  markRead(params: ReadParams) {
    return this.operations.track(params.threadId, 'read', params.localReadHwm, () => this.commands.markRead(params));
  }

  setBlocked(params: BlockParams) {
    return this.operations.track(params.threadId, 'block', params.blocked, () => this.commands.setBlocked(params));
  }

  setMuted(params: MuteParams) {
    return this.operations.track(params.threadId, 'mute', params.muted, () => this.commands.setMuted(params));
  }

  setPinned(params: PinParams) {
    return this.operations.track(params.threadId, 'pin', params.pinned, () => this.commands.setPinned(params));
  }

  private readonly itemState = signal<ConversationItem[]>([]);
  readonly items = this.itemState.asReadonly();
  private readonly loadState = signal<ConversationLoadStatus>('LOADING');
  readonly status = this.loadState.asReadonly();
  private readonly errorState = signal('');
  readonly error = this.errorState.asReadonly();
  private readonly readyState = signal(false);
  readonly navigationReady = this.readyState.asReadonly();

  private readonly lifetime = inject(AppDataLifetime);
  private readonly session = inject(SessionStateService);
  private readonly subscriptions = new Subscription();
  private readonly memberProfiles = inject(MemberProfileRepository);
  private readonly groupMetaPatches = new Map<number, GroupMetaCommitPatch>();

  private withCommittedGroupMeta(item: ConversationItem): ConversationItem {
    if (item.type !== 'GROUP') return item;
    const patch = this.groupMetaPatches.get(item.threadId);
    if (!patch || BigInt(patch.groupMetaFeedId) < BigInt(item.meta.groupMetaFeedId ?? '0')) return item;
    return {
      ...item,
      meta: {
        ...item.meta,
        memberCount: patch.memberCount,
        groupMetaFeedId: patch.groupMetaFeedId,
        announcementFeedId: patch.announcementFeedId,
        announcementText: patch.announcementText,
        announcementCreatedAt: patch.announcementCreatedAt,
        announcementOriginCreatedAt: patch.announcementOriginCreatedAt,
        recoveryThrough: patch.groupMetaRecoveryThrough,
      },
    };
  }
  private readonly threads = new Map<number, ConversationItem>();
  private readonly errors = inject(ErrorHandler);
  private appliedFeedId = 0;
  private targetFeedId = 0;
  private initialized = false;
  private initializing?: Promise<void>;
  private running = false;
  private continuation?: ReturnType<typeof setTimeout>;
  private stopped = false;

  private scheduleFeed(): void {
    if (this.stopped || !this.initialized || this.running ||
        this.continuation !== undefined || this.appliedFeedId >= this.targetFeedId) return;
    this.continuation = setTimeout(() => {
      this.continuation = undefined;
      void this.readFeedRound();
    }, 0);
  }

  private async readFeedRound(): Promise<void> {
    if (this.stopped) return;
    this.running = true;
    const through = this.targetFeedId;
    try {
      // Bound each turn independently of a continuously advancing executor.
      for (let pageNumber = 0; pageNumber < 4 && this.appliedFeedId < through; pageNumber++) {
        const page = await this.repository.readThreadFeedChanges({
          after: this.appliedFeedId, through, take: 100,
        });
        if (this.stopped) return;
        if (page.scannedThrough <= this.appliedFeedId || page.scannedThrough > through ||
            (!page.hasMore && page.scannedThrough !== through))
          throw new Error('Invalid committed conversation page boundary');
        let previousFeedId = this.appliedFeedId;
        for (const item of page.items) {
          if (!Number.isInteger(item.threadFeedId) || item.threadFeedId <= previousFeedId ||
              item.threadFeedId > page.scannedThrough ||
              !Number.isInteger(item.threadOrderId) || item.threadOrderId <= 0 ||
              item.threadOrderId > item.threadFeedId)
            throw new Error('Invalid committed conversation ordering');
          previousFeedId = item.threadFeedId;
        }
        if (page.hasMore && (page.items.length === 0 || previousFeedId !== page.scannedThrough))
          throw new Error('Conversation page did not establish its continuation');
        const updates = page.items.flatMap(item => {
          const current = this.threads.get(item.threadId);
          if (current && current.threadFeedId >= item.threadFeedId) return [];
          return [this.withCommittedGroupMeta(item)];
        });
        const next = mergeThreadItems(this.itemState(), updates);
        for (const item of updates) this.threads.set(item.threadId, item);
        this.itemState.set(next);
        this.appliedFeedId = page.scannedThrough;
      }
    } catch (error) {
      this.failProjection(error);
    } finally {
      this.running = false;
      this.scheduleFeed();
    }
  }

  private failProjection(error: unknown): void {
    if (this.stopped) return;
    this.errorState.set(error instanceof Error ? error.message : String(error));
    this.lifetime.end();
    this.errors.handleError(error);
  }

  constructor() {
    const stop = () => {
      this.subscriptions.unsubscribe();
      this.operations.destroy();
      this.stopped = true;
      if (this.continuation !== undefined) clearTimeout(this.continuation);
      this.continuation = undefined;
      this.threads.clear();
      this.groupMetaPatches.clear();
      this.itemState.set([]);
      this.readyState.set(false);
    };
    this.lifetime.signal.addEventListener('abort', stop, { once: true });
    inject(DestroyRef).onDestroy(() => {
      this.lifetime.signal.removeEventListener('abort', stop);
      stop();
    });
    if (this.lifetime.signal.aborted) { stop(); return; }
    // Subscribe before initialization so commits advance the pending target
    // while the initial database snapshot is being read.
    this.subscriptions.add(this.repository.groupMetaCommitted$.subscribe(data => {
      if (data.userId !== this.session.account()?.userId) return;
      for (const patch of data.patches) {
        const previous = this.groupMetaPatches.get(patch.threadId);
        if (!previous || BigInt(patch.groupMetaFeedId) >= BigInt(previous.groupMetaFeedId)) {
          this.groupMetaPatches.set(patch.threadId, patch);
        }
      }
      this.itemState.update(items => items.map(item => {
        const next = this.withCommittedGroupMeta(item);
        this.threads.set(next.threadId, next);
        return next;
      }));
      this.memberProfiles.notifyChanged(data.threadIds);
    }));
    this.subscriptions.add(this.feedCompletions.committed$.subscribe(feedId => {
      this.targetFeedId = Math.max(this.targetFeedId, feedId);
      this.scheduleFeed();
    }));
    // TODO: Migrate state-feed initialization and profile-demand consumers. They
    // are distinct facts, never a merged global cache-invalidation trigger.
  }

  /** One initialization per admitted data lifetime; never a refresh endpoint. */
  load(): Promise<void> {
    if (this.initializing) return this.initializing;
    this.lifetime.assertActive();
    this.initializing = this.initialize();
    return this.initializing;
  }

  private async initialize(): Promise<void> {
    try {
      // Capture before the snapshot: concurrent commits are replayed from this
      // boundary. Newer rows already present in the snapshot are never regressed.
      const baseline = await this.repository.readCommittedFeedId();
      if (this.stopped) return;
      const items = await this.repository.getThreads();
      if (this.stopped) return;
      // Capture commits made during the snapshot read even when their wake has
      // not yet reached the renderer. Host admission must enable delivery before
      // starting this initialization.
      const committedHead = await this.repository.readCommittedFeedId();
      if (this.stopped) return;
      const projected = items.map(item => this.withCommittedGroupMeta(item)).sort(compareThreadItems);
      for (const item of projected) this.threads.set(item.threadId, item);
      this.itemState.set(projected);
      this.appliedFeedId = baseline;
      this.targetFeedId = Math.max(this.targetFeedId, committedHead);
      this.initialized = true;
      this.loadState.set('READY');
      this.readyState.set(true);
      this.scheduleFeed();
    } catch (error) {
      this.failProjection(error);
      throw error;
    }
  }

  /** Return admitted current facts and observe subsequent committed updates.
   * Abort stops observation, retaining the last value for an unbound dialog.
   * Callers require an initialized P2P conversation; absence is an admission
   * failure, not a nullable business state. */
  observePeer(_threadId: number, signal: AbortSignal): Signal<PeerConversationFacts> {
    signal.throwIfAborted();
    // TODO: Subscribe before reading the initial repository snapshot; admit only
    // initialized P2P facts. Define authoritative friendship/block projection and
    // precedence before exposing the three-state contract. Resolve displayName
    // from the authoritative profile/alias naming policy here, including fallback;
    // profile and alias updates must refresh the same projection. Stop this consumer's
    // subscription on abort without closing its window or stopping shared sync.
    throw new Error('TODO: implement binding-scoped peer conversation observation');
  }

  /** Create once per consumer. This is current state, not an event stream:
   * callers must not use an effect on this selector to reconstruct every seq event. */
  selectThread(threadId: number) {
    return computed(() =>
      this.items().find((item) => item.threadId === threadId),
    );
  }

  /** Transient commit facts, not reconstructed from the coalesced item selector. */
  observeLatest(threadId: number, signal: AbortSignal) {
    let through = this.threads.get(threadId)?.threadFeedId ?? 0;
    return this.feedCompletions.heads$.pipe(
      takeUntil(fromEvent(signal, 'abort')),
      filter(head => {
        if (signal.aborted || head.threadId !== threadId || head.threadFeedId <= through) return false;
        through = head.threadFeedId;
        return true;
      }),
    );
  }

  // TODO: Add a binding-scoped observation capability after auditing the repository
  // notification payload. Subscribe before source initialization and deliver initial
  // state without a read/subscribe race. Distinguish loading/absent from explicit
  // conversation removal; temporary absence must not trigger host teardown.
  // Deliver blocked changes with high priority, explicit removal/teardown facts,
  // and every received latest seq paired with its exact author (not preview author).
  // Do not reconstruct an event history from coalesced item signals, infer missing
  // seqs, duplicate the repository projection or add a second global event relay.
  // Consumer abort stops only that subscription, not shared feed synchronization.

  /** Only a committed feed row advances the cursor and badge. A failed request
   * therefore remains eligible on the next visibility observation. */
  reportVisibleRead(threadId: number, seq: number): void {
    const item = this.threads.get(threadId);
    if (this.stopped || !item || !Number.isSafeInteger(seq) || seq <= (item.lastReadSeq ?? 0)) return;
    this.subscriptions.add(this.markRead({ threadId, localReadHwm: seq }).subscribe({
      error: error => this.errors.handleError(error),
    }));
  }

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
