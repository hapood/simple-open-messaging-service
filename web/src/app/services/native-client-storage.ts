import { DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ClientStorageLifetime } from './client-storage-lifetime';
import type {
  HistoryAnchor,
  QuoteOutcome,
} from '../../../../shared/quote-chain';
import type {
  ClientStorage,
  QuoteEvidence,
  QuoteTarget,
  SparseCommit,
} from './client-storage';
import type { SessionLifecycleService } from './session-lifecycle.service';
import { NativeCommitEventsService } from './native-commit-events.service';
import type { StoredDownloadRecord } from './download-history-storage';
import type { StoredSendTask } from './send-outbox-storage';
import {
  requireNativeChannel,
  tauriInvoke,
} from './platform/internal/native-ipc';
import { invokeAccountState } from './account-state-ipc';
import { nativeProfileRequest } from './native-profile-request';
import type {
  AccountState,
  AccountComposerDraft,
  AccountSelfProfile,
} from '../../../../shared/account-state';
import type {
  ProfileDemand,
  ProfileKey,
} from '../../../../shared/profile-demand';
import type { LocalThreadAttention } from '../../../../shared/thread-attention';
import type {
  ConversationFeedRequest,
  ConversationFeedPage,
} from './conversation/feed-page';
import type {
  ConversationItem,
  Message,
  MessageCreator,
  MessageQueryRow,
  DeletedMessageItem,
} from './model';
import type { MessageRange } from './message-range';
import {
  restoreSessionCacheDescriptor,
  type SessionCacheDescriptor,
} from './session/session-identity';
import {
  AccountCacheEndedError,
  type ClientCacheBinding,
  type ProfileSnapshot,
  type ProfileResolutionAttempt,
  type ProfileNamespaceBinding,
  type ProfileNamespacePairKey,
  type ThreadAttentionProjection,
  type CommitMessagePageInput,
  type CommittedMessagePage,
} from './client-storage.types';
function parseProfileKey(value: unknown): ProfileKey | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const candidate = value as Partial<ProfileKey>;
  if (
    !Number.isSafeInteger(candidate.publisherNamespaceId) ||
    Number(candidate.publisherNamespaceId) < 0 ||
    !Number.isSafeInteger(candidate.profileNamespaceId) ||
    Number(candidate.profileNamespaceId) < 0 ||
    typeof candidate.account !== 'string' ||
    candidate.account.length === 0 ||
    !Number.isSafeInteger(candidate.rev) ||
    Number(candidate.rev) < 1
  )
    return;
  return {
    publisherNamespaceId: Number(candidate.publisherNamespaceId),
    profileNamespaceId: Number(candidate.profileNamespaceId),
    account: candidate.account,
    rev: Number(candidate.rev),
  };
}
/** Native storage adapter. Rust owns durable state, synchronization, and physical cleanup. */
export class NativeClientStorage
  extends ClientStorageLifetime
  implements ClientStorage
{
  /** Number of cached message rows for the active user. Coverage/thread-sync-state rows are deliberately excluded. */
  async countCachedMessages(): Promise<number> {
    return this.runMessageOperation(async () => {
      return tauriInvoke<number>('native_db_count_messages', {
        userId: Number(this.currentUserId),
      });
    });
  }

  /** Evict message bodies and reset coverage. Independent deletion facts and account state survive.
   * Ordering against in-flight message work is owned by IndexedDB store serialization and
   * Rust's `invalidate_database_work` plus the exclusive recreation transaction. */
  async recreateMessageCache(): Promise<void> {
    if (this.messageResetPromise) return this.messageResetPromise;
    if (this.currentUserId == null)
      throw new Error('message db: no active user');
    this.messageResetPromise = this.doRecreateMessageCache();
    try {
      await this.messageResetPromise;
    } finally {
      this.messageResetPromise = null;
    }
  }

  private async doRecreateMessageCache(): Promise<void> {
    if (this.currentUserId == null)
      throw new Error('message db: no active user');
    await tauriInvoke('native_db_recreate_messages');
    return;
  }

  // ---- core sync-state store: keyed synchronization cursors ------------------------------
  async getThreadResourceHeads(): Promise<
    Array<{
      threadId: number;
      tombstoneEndSeq: number;
      groupMetaFeedEndId: string | null;
    }>
  > {
    return this.runAccountOperation(async () => {
      const threads = await tauriInvoke<ConversationItem[]>(
        'native_db_threads',
        { userId: Number(this.currentUserId) },
      );
      return threads.map((thread) => ({
        threadId: thread.threadId,
        tombstoneEndSeq: 0,
        groupMetaFeedEndId: thread.groupMetaFeedEndId,
      }));
    });
  }

  async getThreadStates(): Promise<LocalThreadAttention[]> {
    return this.runAccountOperation(async () => {
      return tauriInvoke<LocalThreadAttention[]>('native_db_thread_states', {
        userId: Number(this.currentUserId),
      });
    });
  }

  /** Read the renderer's missing snapshots and durable feed cursor in one consistent transaction. */
  async readThreadFeedChanges(
    request: ConversationFeedRequest,
  ): Promise<ConversationFeedPage> {
    const { after, through, take } = request;
    if (
      !Number.isInteger(after) ||
      after < 0 ||
      !Number.isInteger(through) ||
      through < after ||
      through > 2147483647 ||
      !Number.isInteger(take) ||
      take < 1 ||
      take > 1000
    )
      throw new Error('invalid conversation feed page request');
    return this.runAccountOperation(async () => {
      return tauriInvoke<ConversationFeedPage>('native_thread_feed_changes', {
        userId: Number(this.currentUserId),
        after,
        through,
        take,
      });
    });
  }

  async advanceThreadRead(
    threadId: number,
    seq: number,
  ): Promise<LocalThreadAttention> {
    return this.runAccountOperation(async () => {
      if (
        !Number.isSafeInteger(threadId) ||
        threadId < 1 ||
        !Number.isSafeInteger(seq) ||
        seq < 0
      )
        throw new Error('invalid local read position');
      return tauriInvoke<LocalThreadAttention>(
        'native_db_advance_thread_read',
        {
          userId: Number(this.currentUserId),
          threadId,
          seq,
        },
      );
    });
  }

  /** Explicit native initialization; browser initialization belongs to schema creation. */
  async initializeAccountState(): Promise<void> {
    return this.runAccountOperation(async () => {
      const binding = this.binding;
      const sessionId = await invokeAccountState(
        'native_db_initialize_account_state',
        {
          userId: Number(this.currentUserId),
        },
      );
      if (this.isStaleBinding(binding)) throw new AccountCacheEndedError();
      this.historySession = { binding, sessionId };
    });
  }

  /** Read the fixed account record, without generic key access. */
  async readAccountState(): Promise<AccountState> {
    return this.runAccountOperation(async () => {
      return invokeAccountState('native_db_read_account_state', {
        userId: Number(this.currentUserId),
      });
    });
  }

  /** Persist the received-page read target, without performing network work. */
  async advanceIntentRequestRead(observedEndId: string): Promise<AccountState> {
    return this.runAccountOperation(async () => {
      return invokeAccountState('native_db_advance_intent_request_read', {
        userId: Number(this.currentUserId),
        observedEndId,
      });
    });
  }

  /** Update only profile-owned fields; never overwrite synchronization progress. */
  async writeSelfProfile(profile: AccountSelfProfile): Promise<void> {
    return this.runAccountOperation(async () => {
      await invokeAccountState('native_db_write_self_profile', {
        userId: Number(this.currentUserId),
        profile,
      });
      return;
    });
  }

  async getThreads(): Promise<ConversationItem[]> {
    return this.runAccountOperation(() => this.getThreadsInternal());
  }

  private async getThreadsInternal(): Promise<ConversationItem[]> {
    const threads = await tauriInvoke<ConversationItem[]>('native_db_threads', {
      userId: Number(this.currentUserId),
    });
    return threads;
  }

  async projectThreadAttention(
    threadId: number,
    self: MessageCreator,
  ): Promise<ThreadAttentionProjection> {
    // The caller owns publication after coalescing committed-fact wakes. An
    // eager event here would bypass its dirty check and publish superseded reads.
    return this.runAccountOperation(() =>
      this.projectThreadAttentionInternal(threadId, self),
    );
  }

  private async projectThreadAttentionInternal(
    threadId: number,
    self: MessageCreator,
  ): Promise<ThreadAttentionProjection> {
    if (
      !Number.isSafeInteger(threadId) ||
      threadId < 1 ||
      !self.account ||
      !Number.isSafeInteger(self.namespaceId) ||
      self.namespaceId < 0
    )
      throw new Error('invalid thread attention projection');
    return tauriInvoke<ThreadAttentionProjection>(
      'native_db_project_thread_attention',
      {
        userId: Number(this.currentUserId),
        threadId,
        owner: self,
      },
    );
  }

  /** Submit one authorized profile demand to the platform-owned database executor.
   * READY results are committed there before this promise resolves. */
  async resolveProfileDemand(
    demand: ProfileDemand,
    options: {
      evidence?: null;
      signal?: AbortSignal;
    } = {},
  ): Promise<ProfileResolutionAttempt> {
    return this.runAccountOperation(() =>
      this.resolveProfileDemandInternal(demand, options),
    );
  }

  private async resolveProfileDemandInternal(
    demand: ProfileDemand,
    options: {
      evidence?: null;
      signal?: AbortSignal;
    },
  ): Promise<ProfileResolutionAttempt> {
    const binding = this.requireAdmittedBinding();
    const userId = this.currentUserId;
    if (userId === null) throw new AccountCacheEndedError();
    const result = await nativeProfileRequest<ProfileResolutionAttempt>(
      Number(userId),
      Object.hasOwn(options, 'evidence') ? { demand, evidence: null } : demand,
      options.signal
        ? AbortSignal.any([binding.signal, options.signal])
        : binding.signal,
    );
    if (!result) throw new Error('database worker unavailable');
    if (this.isStaleBinding(binding)) throw new AccountCacheEndedError();
    return result;
  }

  /** Cached bindings for the given pairs, in request order. Missing rows
   *  are simply absent from the result — callers demand-fill. */
  async getProfileNamespaceBindings(
    pairs: readonly ProfileNamespacePairKey[],
  ): Promise<ProfileNamespaceBinding[]> {
    return this.runAccountOperation(async () => {
      return tauriInvoke<ProfileNamespaceBinding[]>(
        'native_db_profile_namespace_bindings',
        {
          userId: Number(this.currentUserId),
          pairs: pairs.map((pair) => [
            pair.publisherNamespaceId,
            pair.profileNamespaceId,
          ]),
        },
      );
    });
  }

  /** Persists resolve answers from one sync round that ended at
   *  `roundEnd` (change-feed coordinate). A row whose `changeSeq` already
   *  moved past `roundEnd` was expired by a newer round; the stale answer
   *  must not resurrect it. The answer's `expired` flag is stored as-is:
   *  a fresh answer (including a null-domain "no binding" fact) carries
   *  expired=false; a stale-window answer keeps the row expired until the
   *  convergence change re-resolves it. */
  async commitProfileNamespaceBindings(
    entries: readonly Omit<
      ProfileNamespaceBinding,
      'changeSeq' | 'refreshedAt'
    >[],
    roundEnd: number,
  ): Promise<void> {
    await this.runAccountOperation(async () => {
      await tauriInvoke('native_db_commit_profile_namespace_bindings', {
        userId: Number(this.currentUserId),
        entries,
        roundEnd,
      });
      return;
    });
  }

  /** Persist a permanent-loss tomb for a namespace binding (the
   *  FEDERATION_NAMESPACE_UNRECOVERABLE code). Sparse by design: a row's
   *  presence is the tomb; the UI renders "gone". Idempotent — re-writing
   *  the same key refreshes `createdAt` harmlessly. */
  async writeProfileNamespaceTomb(
    pair: ProfileNamespacePairKey,
  ): Promise<void> {
    await this.runAccountOperation(async () => {
      await tauriInvoke('native_db_write_profile_namespace_tomb', {
        userId: Number(this.currentUserId),
        pair,
      });
      return;
    });
  }

  /** Persist a permanent-loss tomb for a profile (the
   *  FEDERATION_PROFILE_UNRECOVERABLE code). Keyed without `profileRev` —
   *  one tomb spans every revision of the account. */
  async writeProfileTomb(key: {
    publisherNamespaceId: number;
    profileNamespaceId: number;
    account: string;
  }): Promise<void> {
    await this.runAccountOperation(async () => {
      await tauriInvoke('native_db_write_profile_tomb', {
        userId: Number(this.currentUserId),
        key,
      });
      return;
    });
  }

  /** Applies one change-feed page: every item either expires a cached row or
   *  plants a tomb for a pair this device has not cached yet (feed pulled,
   *  cache not — the tomb marks the pair known-but-unresolved). Returns the
   *  pairs touched, for optional repository prefetch. A supplied checkpoint
   *  commits atomically with expiry facts. */
  async applyProfileNamespaceChanges(
    items: ReadonlyArray<{
      publisherNamespaceId: number;
      profileNamespaceId: number;
      changeId: number;
    }>,
    checkpoint?: number,
  ): Promise<ProfileNamespacePairKey[]> {
    return this.runAccountOperation(async () => {
      return tauriInvoke<ProfileNamespacePairKey[]>(
        'native_db_apply_profile_namespace_changes',
        {
          userId: Number(this.currentUserId),
          items,
          checkpoint: checkpoint ?? null,
        },
      );
    });
  }

  async getProfile(
    demand: ProfileDemand,
  ): Promise<ProfileSnapshot | undefined> {
    return this.runAccountOperation(async () => {
      return (
        (await tauriInvoke<ProfileSnapshot | null>('native_db_get_profile', {
          userId: Number(this.currentUserId),
          demand,
        })) ?? undefined
      );
    });
  }

  async profileDemandForDemand(demand: ProfileDemand): Promise<ProfileDemand> {
    return demand;
  }

  /** Read the binary avatar selected by an immutable profile snapshot. */
  async getProfileAvatarBlob(digest: string): Promise<Blob | undefined> {
    return this.runAccountOperation(async () => {
      if (!/^[a-f0-9]{64}$/.test(digest)) return undefined;
      const bytes = await tauriInvoke<number[] | null>(
        'native_db_get_profile_avatar',
        {
          userId: Number(this.currentUserId),
          digest,
        },
      );
      return bytes
        ? new Blob([new Uint8Array(bytes)], { type: 'image/webp' })
        : undefined;
    });
  }

  // ---- message store -----------------------------------------------------------------------
  /** Query one cached message window. An absent anchor means the newest/oldest edge. */
  async queryCachedMessages(
    threadId: number,
    orderBy: 'desc' | 'asc',
    take: number,
    anchor?: number,
  ): Promise<Message[]> {
    return this.runMessageOperation(() =>
      this.queryCachedMessagesInternal(threadId, orderBy, take, anchor),
    );
  }

  private async queryCachedMessagesInternal(
    threadId: number,
    orderBy: 'desc' | 'asc',
    take: number,
    anchor?: number,
  ): Promise<Message[]> {
    return this.historyInvoke<Message[]>('native_db_query_messages', {
      threadId,
      anchor: anchor ?? null,
      orderBy,
      take,
    });
  }

  /** Persist a correction for one participant of one cached SYSTEM row only. */
  async correctSystemMessageProfile(
    threadId: number,
    seq: number,
    account: string,
    publisherNamespaceId: number,
    profileNamespaceId: number,
    profileRev: number,
  ): Promise<boolean> {
    if (
      !Number.isSafeInteger(threadId) ||
      threadId < 1 ||
      !Number.isSafeInteger(seq) ||
      seq < 1 ||
      !account ||
      !Number.isSafeInteger(publisherNamespaceId) ||
      publisherNamespaceId < 0 ||
      !Number.isSafeInteger(profileNamespaceId) ||
      profileNamespaceId < 0 ||
      !Number.isSafeInteger(profileRev) ||
      profileRev < 1
    )
      throw new Error('invalid system profile correction');
    return this.runMessageOperation(async () => {
      return tauriInvoke<boolean>('native_db_correct_system_message_profile', {
        userId: Number(this.currentUserId),
        threadId,
        seq,
        account,
        publisherNamespaceId,
        profileNamespaceId,
        profileRev,
      });
    });
  }

  async setMessageMediaStatus(
    threadId: number,
    seq: number,
    status: import('./model').MediaStatus,
  ): Promise<boolean> {
    return this.runMessageOperation(async () => {
      return tauriInvoke<boolean>('native_db_set_message_media_status', {
        userId: Number(this.currentUserId),
        threadId,
        seq,
        status,
      });
    });
  }

  async readQuoteTarget(
    threadId: number,
    anchor: HistoryAnchor,
  ): Promise<QuoteTarget> {
    return this.runMessageOperation(async () => {
      const target = await this.historyInvoke<
        { kind: 'message'; message: Message } | QuoteOutcome | null
      >('native_db_read_quote_target', {
        threadId,
        anchor,
      });
      return target ?? undefined;
    });
  }

  async putCachedMessages(
    messages: MessageQueryRow[],
    evidence?: QuoteEvidence,
  ): Promise<SparseCommit> {
    return this.runMessageOperation(async () => {
      if (messages.length === 0 && !evidence) return { messages: [] };
      return this.historyInvoke<SparseCommit>('native_db_put_cached_messages', {
        messages,
        ...(evidence && { evidence }),
      });
    });
  }

  /** Count visible message slots in (afterSeq, throughSeq].
   * The caller bounds this interval by the server projection and visibility window.
   * Persisted deletion markers are invisible and contribute zero.
   */
  async countUnreadMessageSlots(
    threadId: number,
    afterSeq: number,
    throughSeq: number,
    self: MessageCreator,
  ): Promise<number> {
    if (
      !Number.isInteger(threadId) ||
      threadId <= 0 ||
      threadId > 2147483647 ||
      !Number.isInteger(afterSeq) ||
      afterSeq < 0 ||
      !Number.isInteger(throughSeq) ||
      throughSeq < afterSeq ||
      throughSeq > 2147483647 ||
      !self.account ||
      !Number.isInteger(self.namespaceId) ||
      self.namespaceId < 0 ||
      self.namespaceId > 2147483647
    )
      throw new Error('Invalid unread message count range or identity');
    const owner = self;
    return this.runMessageOperation(async () => {
      return tauriInvoke<number>('native_db_count_unread_message_slots', {
        userId: Number(this.currentUserId),
        threadId,
        afterSeq,
        throughSeq,
        owner,
      });
    });
  }

  async getMessageRanges(threadId: number): Promise<MessageRange[]> {
    return this.historyInvoke<MessageRange[]>('native_db_get_message_ranges', {
      threadId,
    });
  }

  async getMessageHead(threadId: number): Promise<number | undefined> {
    return (
      (await this.historyInvoke<number | null>('native_db_get_message_head', {
        threadId,
      })) ?? undefined
    );
  }

  async putMessageHead(
    threadId: number,
    knownNewestSeq: number,
  ): Promise<void> {
    if (!Number.isSafeInteger(knownNewestSeq) || knownNewestSeq < 0)
      throw new Error('known newest message sequence is invalid');
    return this.runMessageOperation(async () => {
      await this.historyInvoke('native_db_put_message_head', {
        threadId,
        knownNewestSeq,
      });
      return;
    });
  }

  async getMessage(
    threadId: number,
    seq: number,
  ): Promise<Message | undefined> {
    return this.runMessageOperation(() =>
      this.getMessageInternal(threadId, seq),
    );
  }

  private async getMessageInternal(
    threadId: number,
    seq: number,
  ): Promise<Message | undefined> {
    return (
      (await this.historyInvoke<Message | null>('native_db_get_message', {
        threadId,
        seq,
      })) ?? undefined
    );
  }

  async getDeletedHwm(threadId: number): Promise<number> {
    return this.runMessageOperation(async () => {
      const hwm = await tauriInvoke<number>('native_db_get_deleted_hwm', {
        userId: Number(this.currentUserId),
        threadId,
      });
      return hwm;
    });
  }

  async applyDeletedMessages(
    threadId: number,
    items: DeletedMessageItem[],
    hwm: number,
  ): Promise<void> {
    return this.runMessageOperation(async () => {
      if (!Number.isSafeInteger(threadId) || threadId < 1)
        throw new Error('invalid deleted-message thread');
      if (!Number.isSafeInteger(hwm) || hwm < 0)
        throw new Error('deleted-message HWM must be a non-negative integer');
      if (
        items.some(
          (item) =>
            item.threadId !== threadId ||
            !Number.isSafeInteger(item.deletionSeq) ||
            item.deletionSeq < 1 ||
            item.deletionSeq > hwm ||
            !Number.isSafeInteger(item.messageSeq) ||
            item.messageSeq < 1 ||
            !['USER_RETRACTION', 'MODERATION_REMOVAL'].includes(item.type),
        )
      )
        throw new Error('deleted-message page contains invalid coordinates');
      await tauriInvoke('native_db_apply_deleted_messages', {
        userId: Number(this.currentUserId),
        threadId,
        items,
        hwm,
      });
      return;
    });
  }

  async getNewestMessages(threadIds: number[]): Promise<Message[]> {
    return this.runMessageOperation(() =>
      this.getNewestMessagesInternal(threadIds),
    );
  }

  private async getNewestMessagesInternal(
    threadIds: number[],
  ): Promise<Message[]> {
    if (threadIds.length === 0) return [];
    return tauriInvoke<Message[]>('native_db_newest_messages', {
      userId: Number(this.currentUserId),
      threadIds,
    });
  }

  private async deleteMessagesByThreadInternal(
    threadId: number,
  ): Promise<void> {
    await tauriInvoke('native_db_delete_messages_by_thread', {
      userId: Number(this.currentUserId),
      threadId,
    });
    return;
  }
  private readonly nativeCommits = inject(NativeCommitEventsService);

  private readonly destroyRef = inject(DestroyRef);

  constructor(lifecycle: SessionLifecycleService) {
    super(lifecycle);
    // Rust → renderer local completions feed the same Subjects the browser
    // worker drives, keeping ThreadStoreService platform-agnostic.
    this.nativeCommits.committed$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((m) => {
        if (!this.binding.admitted || this.currentUserId === null) return;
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

  async writeComposerDrafts(drafts: AccountComposerDraft[]): Promise<void> {
    return this.runAccountOperation(async () => {
      await invokeAccountState('native_db_write_composer_drafts', {
        userId: Number(this.currentUserId),
        drafts,
      });
    });
  }

  async enqueuePendingSend(task: StoredSendTask): Promise<void> {
    return this.runAccountOperation(async () => {
      this.validatePendingSend(task);
      return tauriInvoke<void>('native_send_enqueue', { task });
    });
  }

  async pendingSend(clientMessageId: string): Promise<StoredSendTask | null> {
    return this.runAccountOperation(() =>
      tauriInvoke<StoredSendTask | null>('native_send_get', {
        clientMessageId,
      }),
    );
  }

  async pendingSends(): Promise<StoredSendTask[]> {
    return this.runAccountOperation(() =>
      tauriInvoke<StoredSendTask[]>('native_send_list'),
    );
  }

  async removePendingSend(clientMessageId: string): Promise<void> {
    return this.runAccountOperation(() =>
      tauriInvoke<void>('native_send_remove', { clientMessageId }),
    );
  }

  async clearPendingSends(): Promise<void> {
    return this.runAccountOperation(() =>
      tauriInvoke<void>('native_send_clear'),
    );
  }

  async putDownloadRecord(record: StoredDownloadRecord): Promise<void> {
    return this.runAccountOperation(() =>
      tauriInvoke<void>('native_download_put', { record }),
    );
  }

  async downloadRecords(): Promise<StoredDownloadRecord[]> {
    return this.runAccountOperation(() =>
      tauriInvoke<StoredDownloadRecord[]>('native_download_list'),
    );
  }

  async removeDownloadRecord(id: string, deleteFile = false): Promise<void> {
    return this.runAccountOperation(async () => {
      await tauriInvoke('native_download_remove', { id, deleteFile });
    });
  }

  async clearDownloadRecords(deleteFiles: boolean): Promise<void> {
    return this.runAccountOperation(async () => {
      await tauriInvoke('native_download_clear', { deleteFiles });
    });
  }

  async openDownloadRecord(id: string): Promise<void> {
    return this.runAccountOperation(async () => {
      await tauriInvoke('native_download_open', { id });
    });
  }

  private currentUserIdAsNumber(): number | undefined {
    return this.currentUserId === null ? undefined : Number(this.currentUserId);
  }
  private messageResetPromise: Promise<void> | null = null;
  private sessionCache: SessionCacheDescriptor | null = null;
  bindSessionCache(value: SessionCacheDescriptor): void {
    const descriptor = restoreSessionCacheDescriptor(value);
    if (this.sessionCache?.id === descriptor.id) return;
    if (this.currentUserId !== null)
      throw new Error(
        'storage: close session resources before rebinding cache',
      );
    this.sessionCache = descriptor;
  }
  async initializeSessionCache(): Promise<void> {
    throw new Error('Native session preparation belongs to Rust');
  }
  async recreateSessionCache(): Promise<void> {
    throw new Error('Native session recovery belongs to Rust');
  }
  async openForUser(userId: string): Promise<null> {
    return this.openExistingForUser(userId);
  }
  async openExistingForUser(userId: string): Promise<null> {
    this.assertAppDataActive();
    this.retireBinding();
    this.currentUserId = userId;
    this.activateBinding();
    const binding = this.binding;
    await this.initializeAccountState();
    this.assertAppDataActive();
    if (this.isStaleBinding(binding)) throw new AccountCacheEndedError();
    this.ready.set(true);
    return null;
  }
  async recreateForUser(userId: string): Promise<null> {
    if (this.appDataEnded) {
      await this.close();
      return null;
    }
    return this.openExistingForUser(userId);
  }
  async close(): Promise<void> {
    this.retireBinding();
    this.currentUserId = null;
  }
  async closeAndDelete(userId: string): Promise<void> {
    await this.close();
    await tauriInvoke('native_db_clear_user', { userId: Number(userId) });
  }
  async deleteMessagesByThread(threadId: number): Promise<void> {
    return this.runMessageOperation(() =>
      this.deleteMessagesByThreadInternal(threadId),
    );
  }
  private historySession?: { binding: ClientCacheBinding; sessionId: string };

  private async historyInvoke<T>(
    command: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    const binding = this.requireAdmittedBinding();
    const session = this.historySession;
    if (session?.binding !== binding || !session.sessionId)
      throw new AccountCacheEndedError();
    const result = await tauriInvoke<T>(command, {
      ...args,
      sessionId: session.sessionId,
      userId: Number(this.currentUserId),
    });
    if (this.isStaleBinding(binding)) throw new AccountCacheEndedError();
    return result;
  }

  async commitMessagePage(
    input: CommitMessagePageInput,
    lifetime?: AbortSignal,
  ): Promise<CommittedMessagePage> {
    const binding = this.requireAdmittedBinding();
    const signal = lifetime
      ? AbortSignal.any([binding.signal, lifetime])
      : binding.signal;
    signal.throwIfAborted();
    const Channel = requireNativeChannel();
    let requestId: string | undefined;
    const cancel = () => {
      if (!requestId) return;
      void tauriInvoke('native_message_history_cancel', { requestId }).catch(
        () => undefined,
      );
    };
    // Rust acknowledges only after registering the child cancellation token.
    const registered = new Channel<string>((id) => {
      requestId = id;
      if (signal.aborted) cancel();
    });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await this.historyInvoke<CommittedMessagePage>(
        'native_db_commit_message_page',
        { input, registered },
      );
    } finally {
      signal.removeEventListener('abort', cancel);
      if (this.isStaleBinding(binding)) throw new AccountCacheEndedError();
      signal.throwIfAborted();
    }
  }
  async pullProfileNamespaceChanges(_anchor?: number): Promise<void> {
    this.assertAppDataActive();
  }
  async resolveProfileNamespacePairs(
    _pairs: readonly ProfileNamespacePairKey[],
    _roundEnd: number,
  ): Promise<{
    pending: ProfileNamespacePairKey[];
    failed: ProfileNamespacePairKey[];
    unrecoverable: ProfileNamespacePairKey[];
  }> {
    throw new Error(
      'Native namespace resolution belongs to the Rust watch engine',
    );
  }

  async applyProfileEvent(
    event: 'PROFILE_AVAILABLE' | 'PROFILE_UNAVAILABLE',
    data: unknown,
  ): Promise<void> {
    return this.runAccountOperation(() =>
      this.applyProfileEventInternal(event, data),
    );
  }
  private async applyProfileEventInternal(
    event: 'PROFILE_AVAILABLE' | 'PROFILE_UNAVAILABLE',
    data: unknown,
  ): Promise<void> {
    const key = parseProfileKey(data);
    if (!key) return;
    if (event === 'PROFILE_UNAVAILABLE') {
      const reason =
        data &&
        typeof data === 'object' &&
        typeof (data as { reason?: unknown }).reason === 'string'
          ? (data as { reason: string }).reason
          : 'TEMPORARILY_UNAVAILABLE';
      this.profileWake.next({ event, key, reason });
      return;
    }
    const result = await this.resolveProfileDemand(
      {
        publisherNamespaceId: key.publisherNamespaceId,
        lookup: 'ACCOUNT_PROFILE',
        target: {
          profileNamespaceId: key.profileNamespaceId,
          account: key.account,
          rev: key.rev,
        },
      },
      { evidence: null },
    );
    // Native SSE is delivered after SQLite materialization. Browser commits
    // notify through the worker instead of emitting again at the request layer.
    if (result.status === 'READY') {
      this.profileWake.next({ event, key });
    }
  }
}
