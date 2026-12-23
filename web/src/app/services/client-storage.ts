import { InjectionToken, type Signal } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  AccountState,
  AccountSelfProfile,
  AccountComposerDraft,
} from '../../../../shared/account-state';
import type { ProfileDemand } from '../../../../shared/profile-demand';
import type { LocalThreadAttention } from '../../../../shared/thread-attention';
import type { MessageDeletionType } from '../../../../shared/message-tomb';
import type { SessionCacheDescriptor } from './session/session-identity';
import type { StoredSendTask } from './send-outbox-storage';
import type { StoredDownloadRecord } from './download-history-storage';
import type { CommittedThreadFeed } from './committed-feed-contract';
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
import type { NotificationTargetChange } from './notification-descriptor.model';
import type { GroupMetaCommitPatch } from './group-meta-model';
import type { MessageRange } from './message-range';
import type {
  ProfileSnapshot,
  ProfileResolutionAttempt,
  ProfileWake,
  ProfileNamespaceBinding,
  ProfileNamespacePairKey,
  ThreadAttentionProjection,
  CommitMessagePageInput,
  CommittedMessagePage,
} from './client-storage.types';
import type {
  HistoryAnchor,
  QuoteOutcome,
} from '../../../../shared/quote-chain';

export type QuoteTarget =
  | { kind: 'message'; message: Message }
  | QuoteOutcome
  | undefined;
export interface SparseCommit {
  /** Effective live slots in input order, excluding suppressed candidates. */
  messages: Message[];
  /** Effective terminal coordinate in the same transaction, only for evidence writes. */
  target?: NonNullable<QuoteTarget>;
}
export interface QuoteEvidence {
  threadId: number;
  outcome: QuoteOutcome;
}

export interface StorageLifecycle {
  bindSessionCache(value: SessionCacheDescriptor): void;
  initializeSessionCache(): Promise<void>;
  recreateSessionCache(): Promise<void>;
  readonly numericUserId: number | null;
  bindAppDataLifetime(signal: AbortSignal): void;
  openForUser(userId: string): Promise<unknown>;
  openExistingForUser(userId: string): Promise<unknown>;
  recreateForUser(userId: string): Promise<unknown>;
  closeAndDelete(userId: string): Promise<void>;
  close(): Promise<void>;
  dispose(): void;
  readonly ready: Signal<boolean>;
  readonly workerFailed$: Observable<void>;
}

export interface PendingSendStorage {
  enqueuePendingSend(task: StoredSendTask): Promise<void>;
  pendingSend(clientMessageId: string): Promise<StoredSendTask | null>;
  pendingSends(): Promise<StoredSendTask[]>;
  removePendingSend(clientMessageId: string): Promise<void>;
  clearPendingSends(): Promise<void>;
}

export interface DownloadHistoryStorage {
  putDownloadRecord(record: StoredDownloadRecord): Promise<void>;
  downloadRecords(): Promise<StoredDownloadRecord[]>;
  removeDownloadRecord(id: string, _deleteFile?: boolean): Promise<void>;
  clearDownloadRecords(_deleteFiles: boolean): Promise<void>;
  openDownloadRecord(_id: string): Promise<void>;
}

export interface AccountStorage {
  initializeAccountState(): Promise<void>;
  readAccountState(): Promise<AccountState>;
  advanceIntentRequestRead(observedEndId: string): Promise<AccountState>;
  writeComposerDrafts(drafts: AccountComposerDraft[]): Promise<void>;
}

export interface ConversationStorage {
  bindThreadFeedCompletionSink(
    sink: (commit: CommittedThreadFeed) => void,
  ): void;
  getThreadResourceHeads(): Promise<
    Array<{
      threadId: number;
      tombstoneEndSeq: number;
      groupMetaFeedEndId: string | null;
    }>
  >;
  getThreadStates(): Promise<LocalThreadAttention[]>;
  readThreadFeedChanges(
    request: ConversationFeedRequest,
  ): Promise<ConversationFeedPage>;
  advanceThreadRead(
    threadId: number,
    seq: number,
  ): Promise<LocalThreadAttention>;
  getThreads(): Promise<ConversationItem[]>;
  projectThreadAttention(
    threadId: number,
    self: MessageCreator,
  ): Promise<ThreadAttentionProjection>;
  readonly notificationTargetChanges$: Observable<NotificationTargetChange>;
  readonly groupMetaCommitted$: Observable<{
    userId: number;
    threadIds: number[];
    patches: GroupMetaCommitPatch[];
  }>;
  readonly stateFeedCommitted$: Observable<{ userId: number }>;
}

export interface ProfileStorage {
  applyProfileEvent(
    event: 'PROFILE_AVAILABLE' | 'PROFILE_UNAVAILABLE',
    data: unknown,
  ): Promise<void>;
  writeSelfProfile(profile: AccountSelfProfile): Promise<void>;
  resolveProfileDemand(
    demand: ProfileDemand,
    options?: { evidence?: null; signal?: AbortSignal },
  ): Promise<ProfileResolutionAttempt>;
  getProfileNamespaceBindings(
    pairs: readonly ProfileNamespacePairKey[],
  ): Promise<ProfileNamespaceBinding[]>;
  commitProfileNamespaceBindings(
    entries: readonly Omit<
      ProfileNamespaceBinding,
      'changeSeq' | 'refreshedAt'
    >[],
    roundEnd: number,
  ): Promise<void>;
  writeProfileNamespaceTomb(pair: ProfileNamespacePairKey): Promise<void>;
  writeProfileTomb(key: {
    publisherNamespaceId: number;
    profileNamespaceId: number;
    account: string;
  }): Promise<void>;
  applyProfileNamespaceChanges(
    items: ReadonlyArray<{
      publisherNamespaceId: number;
      profileNamespaceId: number;
      changeId: number;
    }>,
    checkpoint?: number,
  ): Promise<ProfileNamespacePairKey[]>;
  pullProfileNamespaceChanges(anchor?: number): Promise<void>;
  resolveProfileNamespacePairs(
    pairs: readonly ProfileNamespacePairKey[],
    roundEnd: number,
  ): Promise<{
    pending: ProfileNamespacePairKey[];
    failed: ProfileNamespacePairKey[];
    unrecoverable: ProfileNamespacePairKey[];
  }>;
  getProfile(demand: ProfileDemand): Promise<ProfileSnapshot | undefined>;
  profileDemandForDemand(demand: ProfileDemand): Promise<ProfileDemand>;
  getProfileAvatarBlob(digest: string): Promise<Blob | undefined>;
  correctSystemMessageProfile(
    threadId: number,
    seq: number,
    account: string,
    publisherNamespaceId: number,
    profileNamespaceId: number,
    profileRev: number,
  ): Promise<boolean>;
  readonly profileWake$: Observable<ProfileWake>;
  readonly profileNamespaceWake$: Observable<ProfileNamespacePairKey[]>;
}

export interface MessageStorage {
  countCachedMessages(): Promise<number>;
  recreateMessageCache(): Promise<void>;
  queryCachedMessages(
    threadId: number,
    orderBy: 'desc' | 'asc',
    take: number,
    anchor?: number,
  ): Promise<Message[]>;
  setMessageMediaStatus(
    threadId: number,
    seq: number,
    status: import('./model').MediaStatus,
  ): Promise<boolean>;
  /** Return persisted live input slots in request order without extending coverage. */
  readQuoteTarget(
    threadId: number,
    anchor: HistoryAnchor,
  ): Promise<QuoteTarget>;
  putCachedMessages(
    messages: MessageQueryRow[],
    evidence?: QuoteEvidence,
  ): Promise<SparseCommit>;
  countUnreadMessageSlots(
    threadId: number,
    afterSeq: number,
    throughSeq: number,
    self: MessageCreator,
  ): Promise<number>;
  getMessageRanges(threadId: number): Promise<MessageRange[]>;
  getMessageHead(threadId: number): Promise<number | undefined>;
  putMessageHead(threadId: number, knownNewestSeq: number): Promise<void>;
  commitMessagePage(
    input: CommitMessagePageInput,
    lifetime?: AbortSignal,
  ): Promise<CommittedMessagePage>;
  getMessage(threadId: number, seq: number): Promise<Message | undefined>;
  getDeletedHwm(threadId: number): Promise<number>;
  applyDeletedMessages(
    threadId: number,
    items: DeletedMessageItem[],
    hwm: number,
  ): Promise<void>;
  getNewestMessages(threadIds: number[]): Promise<Message[]>;
  deleteMessagesByThread(threadId: number): Promise<void>;
  readonly messageDbCommitted$: Observable<{
    userId: number;
    threadId: number;
  }>;
  readonly tombstoneCommitted$: Observable<{
    threadId: number;
    deletions: Array<{ seq: number; type: MessageDeletionType }>;
  }>;
}
/** Renderer domain storage capabilities. Browser executor-only writes are not part of this port. */
export interface ClientStorage
  extends StorageLifecycle,
    PendingSendStorage,
    DownloadHistoryStorage,
    AccountStorage,
    ConversationStorage,
    ProfileStorage,
    MessageStorage {}
export const ClientStorage = new InjectionToken<ClientStorage>('ClientStorage');
