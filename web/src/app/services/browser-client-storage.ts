import { ClientStorageLifetime } from './client-storage-lifetime';
import type {
  ClientStorage,
  QuoteEvidence,
  QuoteTarget,
  SparseCommit,
} from './client-storage';
import type {
  HistoryAnchor,
  QuoteOutcome,
} from '../../../../shared/quote-chain';
import {
  ProfileSnapshot,
  ProfileResolutionAttempt,
  ProfileWake,
  AccountInvalidationSource,
  ProfileNamespaceBinding,
  ProfileNamespacePairKey,
  ProfileNamespaceTomb,
  ProfileTomb,
  CommitMessagePageInput,
  CommittedMessagePage,
  AccountCacheEndedError,
  ClientCacheBinding,
  LocalCacheUnavailableError,
  LocalCacheCorruptionError,
  LocalCacheVersionMismatchError,
  ThreadAttentionProjection,
} from './client-storage.types';
import type { MessagePreviewPresentation } from '../../../../shared/message-preview';
import { BusinessCode } from './biz-code';
import type { CommittedThreadFeed } from './committed-feed-contract';
import type {
  ConversationFeedPage,
  ConversationFeedRequest,
} from './conversation/feed-page';
import {
  advanceThreadResourceTargets,
  type ThreadResourceTargets,
} from './thread-resource-sync';
import {
  BrowserDownloadHistoryStorage,
  type StoredDownloadRecord,
} from './download-history-storage';
import {
  BrowserSendOutboxStorage,
  type StoredSendTask,
} from './send-outbox-storage';
import { createGroupMeta } from './model';
import {
  restoreThread,
  projectThreadPreview,
  createLocalThreadState,
  threadAttentionFields,
  type StoredGroupMeta,
  type LocalThreadState,
} from './thread-record';
import { signal } from '@angular/core';
import { filter, Subject, type Observable, type Subscription } from 'rxjs';
import { apiPrefix } from './constants';
import type { ThreadFeedSyncResult } from './thread-feed-sync';
import type { NotificationTargetChange } from './notification-descriptor.model';
import type {
  ClientGroupMetaApply,
  ClientGroupMetaFeedPage,
  GroupMetaCommitPatch,
} from './group-meta-model';
export type {
  ClientGroupMetaApply,
  ClientGroupMetaFeedPage,
  GroupMetaCommitPatch,
} from './group-meta-model';
import {
  openDB,
  deleteDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPObjectStore,
  type OpenDBCallbacks,
} from 'idb';
import {
  type ConversationItem,
  type DeletedMessageItem,
  type Message,
  type MessageCreator,
  type MessageQueryRow,
} from './model';
import { type MessageDeletionType } from '../../../../shared/message-tomb';
import type {
  AccountState,
  AccountSelfProfile,
  AccountComposerDraft,
} from '../../../../shared/account-state';
import type { AccountStateStorage } from '../../../../shared/account-state-ipc';

import { parseIncomingRequestHead } from '../../../../shared/relationship-request';
import { parseClientStateFeedItem } from '../../../../shared/client-state-feed';
import type { ClientStateFeedItem } from './user.service';

import { decodeProfileAvatar } from './profile-avatar-bytes';
import {
  reduceMessageRanges,
  validateMessageResponse,
  type MessageInterval,
  type MessageRange,
  type ServerMessageRange,
} from './message-range';
import {
  advanceLocalAttentionRead,
  mergeThreadAttention,
  attentionSnapshot,
  projectThreadAttention,
  type LocalThreadAttention,
  type ThreadFeedSnapshot,
} from '../../../../shared/thread-attention';
import {
  type ProfileDemand,
  type ProfileKey,
} from '../../../../shared/profile-demand';
import { TrailingSingleFlight } from '../../../../shared/trailing-single-flight';
import {
  restoreSessionCacheDescriptor,
  type SessionCacheDescriptor,
} from './session/session-identity';
type CachedMessageBody = Message;
type CachedMessageTomb = {
  threadId: number;
  seq: number;
  contentType: 'TOMB';
  isDeleted: true;
  deletionType: MessageDeletionType;
};
/** Live message bodies and deletion tombstones share the `messages` store. */
type CachedMessage = CachedMessageBody | CachedMessageTomb;
/** Read each identity once, then fold repeated input identities in caller order.
 * Queue requests together instead of waiting for an IndexedDB round trip per row. */
async function readCachedMessageBatch(
  store: {
    get(key: [number, number]): Promise<CachedMessage | undefined>;
  },
  rows: Array<{
    threadId: number;
    seq: number;
  }>,
): Promise<Map<string, CachedMessage | undefined>> {
  const keys = new Map(
    rows.map(({ threadId, seq }) => [
      `${threadId}:${seq}`,
      [threadId, seq] as [number, number],
    ]),
  );
  return new Map(
    await Promise.all(
      [...keys].map(
        async ([key, identity]) => [key, await store.get(identity)] as const,
      ),
    ),
  );
}
function isCachedMessageBody(value: CachedMessage): value is CachedMessageBody {
  return !value.isDeleted && 'content' in value;
}
function validateMessageRows(rows: MessageQueryRow[]): void {
  for (const row of rows) {
    if (
      !Number.isSafeInteger(row.threadId) ||
      row.threadId < 1 ||
      !Number.isSafeInteger(row.seq) ||
      row.seq < 1
    )
      throw new Error('invalid message coordinates');
    if ((row.contentType as string) === 'TOMB' || row.isDeleted)
      throw new Error('message pages must contain live bodies only');
  }
}
function readDeletedHwm(value: unknown): number {
  if (value === undefined)
    throw new Error('missing required deleted-message HWM');
  if (Number.isSafeInteger(value) && (value as number) >= 0)
    return value as number;
  throw new Error('deleted-message HWM must be a non-negative integer');
}
function readMessageEndSeq(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (Number.isSafeInteger(value) && (value as number) >= 0)
    return value as number;
  throw new Error('message end sequence must be a non-negative integer');
}
/** Thread preview projection stored alongside account and message state. */
type ThreadPreview = NonNullable<ThreadFeedSnapshot['previews']>[number];
type LocalThreadStatePreview = {
  threadId: number;
  seq: number;
  createdAt: string;
  senderAccount: string;
  senderProfileNamespaceId: number;
  senderProfileRev: number;
  status: ThreadPreview['status'];
  presentation: MessagePreviewPresentation | null;
};
function storeThreadPreview(
  threadId: number,
  preview: ThreadPreview,
): LocalThreadStatePreview {
  return {
    threadId,
    seq: preview.seq,
    createdAt: preview.createdAt,
    senderAccount: preview.sender.account,
    senderProfileNamespaceId: preview.sender.profileNamespaceId,
    senderProfileRev: preview.sender.profileRev,
    status: preview.status,
    presentation: preview.presentation ?? null,
  };
}
function restoreThreadPreview(row: LocalThreadStatePreview): ThreadPreview {
  return {
    seq: row.seq,
    createdAt: row.createdAt,
    sender: {
      account: row.senderAccount,
      profileNamespaceId: row.senderProfileNamespaceId,
      profileRev: row.senderProfileRev,
    },
    status: row.status,
    ...(row.presentation === null ? {} : { presentation: row.presentation }),
  };
}
function withStoredPreview(
  state: LocalThreadState,
  row: LocalThreadStatePreview | undefined,
  targets: ThreadResourceTargets | undefined,
): LocalThreadAttention {
  if (!targets) throw new Error('missing thread resource targets');
  const {
    threadId,
    threadFeedId,
    type,
    publisherNamespaceId,
    conversationState,
    blocked,
    role,
    profileAccount,
    alias,
    profileRev,
    joinRequestEndFeedId,
    joinRequestReadFeedId,
    groupInviteEndFeedId,
    lastReadSeq,
    announcementReadFeedId,
    unreadCount,
    localReadSeq,
  } = state;
  return {
    threadId,
    threadFeedId,
    threadOrderId: state.threadOrderId,
    muted: state.muted,
    pinned: state.pinned,
    pinnedAt: state.pinnedAt,
    type,
    publisherNamespaceId,
    selfMentionNamespaceId: state.selfMentionNamespaceId,
    conversationState,
    blocked,
    role,
    alias,
    profileRev,
    messageEndSeq: targets.messageEndSeq,
    joinRequestEndFeedId,
    joinRequestReadFeedId,
    groupInviteEndFeedId,
    lastReadSeq,
    announcementReadFeedId,
    unreadCount,
    localReadSeq,
    profileAccount,
    previews: row ? [restoreThreadPreview(row)] : [],
  };
}
export interface BrowserClientSchema extends DBSchema {
  profiles: {
    key: [number, number, string, number];
    value: ProfileSnapshot;
  };
  profileAvatarBlobs: {
    key: string;
    value: {
      digest: string;
      blob: Blob;
    };
  };
  profileNamespaces: {
    key: [number, number];
    value: ProfileNamespaceBinding;
  };
  profileNamespaceTombs: {
    key: [number, number];
    value: ProfileNamespaceTomb;
  };
  profileTombs: {
    key: [number, number, string];
    value: ProfileTomb;
  };
  /** One record per conversation, keyed by `threadId` (the field is the keyPath). */
  threads: {
    key: number;
    value: LocalThreadState;
    indexes: {
      byFeed: number;
    };
  };
  threadResourceSync: {
    key: number;
    value: ThreadResourceTargets;
  };
  groupMeta: {
    key: number;
    value: StoredGroupMeta;
  };
  threadPreviews: {
    key: number;
    value: LocalThreadStatePreview;
  };
  /** One fixed record for account metadata and synchronization coordinates. */
  accountState: {
    key: 'account';
    value: AccountState;
  };
  /** One record per message or deletion tombstone, keyed by `[threadId, seq]`. */
  messages: {
    key: [number, number];
    value: CachedMessage;
    indexes: {
      byOrigin: [number, number, number];
      byLocalOrigin: [number, number, number, number];
    };
  };
  quoteEvidence: {
    key: QuoteKey;
    value: QuoteOutcome | { kind: 'tomb' };
  };
  messageRanges: {
    key: [number, number];
    value: MessageRange;
    indexes: {
      byThreadRight: [number, number];
    };
  };
}
const IDB_FORMAT_VERSION = 5;
type QuoteKey = [threadId: number, namespaceId: number, seq: number];
function quoteKey(threadId: number, anchor: HistoryAnchor): QuoteKey {
  return anchor.kind === 'local'
    ? [threadId, 0, anchor.seq]
    : [threadId, anchor.namespaceId, anchor.originSeq];
}

function remoteAlias(row: Message): QuoteKey | undefined {
  if (!row.publisherNamespaceId || row.originSeq == null) return undefined;
  return [row.threadId, row.publisherNamespaceId, row.originSeq];
}
function idbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}
/**
 * Open a cache without a version so that its physical format is preserved. Without a version an
 * absent database is created at version 1, so the upgrade callback aborts that accidental creation
 * and reports it to `onCreationRefused` before the open fails.
 */
function openPreservingFormat(
  name: string,
  onCreationRefused: () => void,
  callbacks: Pick<OpenDBCallbacks<BrowserClientSchema>, 'blocking'> = {},
): Promise<IDBPDatabase<BrowserClientSchema>> {
  return openDB<BrowserClientSchema>(name, undefined, {
    ...callbacks,
    upgrade(_db, _oldVersion, _newVersion, transaction) {
      // idb wraps the upgrade transaction separately from the open request.
      void transaction.done.catch(() => undefined);
      onCreationRefused();
      transaction.abort();
    },
  });
}
/**
 * Whether a failed open of a cache that enumeration just reported evidences damage. Only a backend
 * that could not read an existing database does. The aborted upgrade means the cache vanished after
 * enumeration, a missing database is the same absence, and refused storage access is a policy
 * outcome; none of them says the content is damaged.
 */
function isUnreadableCache(cause: unknown, creationRefused: boolean): boolean {
  if (creationRefused) return false;
  const name = (
    cause as
      | {
          name?: unknown;
        }
      | null
      | undefined
  )?.name;
  return (
    name !== 'NotFoundError' &&
    name !== 'NotAllowedError' &&
    name !== 'SecurityError'
  );
}
function unreadableCache(
  name: string,
  cause: unknown,
): LocalCacheCorruptionError {
  return new LocalCacheCorruptionError(`unreadable local cache: ${name}`, {
    cause,
  });
}
function invalidCache(name: string): LocalCacheCorruptionError {
  return new LocalCacheCorruptionError(`invalid local cache: ${name}`);
}
function normalizeProfileSnapshot<T extends ProfileSnapshot>(snapshot: T): T {
  return {
    ...snapshot,
    account: snapshot.account.trim().toLowerCase(),
  };
}
function profileStoreKey(
  profile: ProfileSnapshot,
): [number, number, string, number] {
  return [
    profile.publisherNamespaceId,
    profile.profileNamespaceId,
    profile.account,
    profile.profileRev,
  ];
}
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
export type StateFeedWorkerFactory = () => Worker | null;
/** Fire-and-forget events the worker pushes without a request id. */
type StateFeedWorkerEvent =
  | {
      type: 'message-db-committed';
      userId: number;
      threadId: number;
    }
  | {
      type: 'profile-wake';
      wake: ProfileWake;
    }
  | {
      type: 'tombstone-committed';
      threadId: number;
      tombstones: Array<{
        seq: number;
        type: 'USER_RETRACTION' | 'MODERATION_REMOVAL';
      }>;
    }
  | {
      type: 'thread-feed-committed';
      userId: number;
      feedId: number;
    }
  | {
      type: 'thread-attention-projection-committed';
      userId: number;
      projection: ThreadAttentionProjection;
    }
  | {
      type: 'group-meta-committed';
      userId: number;
      threadIds: number[];
      patches: GroupMetaCommitPatch[];
    }
  | {
      type: 'state-feed-committed';
      userId: number;
    };
/** A request response carrying the pending id. */
type StateFeedWorkerResponse =
  | {
      id: number;
      ok: true;
      result?: unknown;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };
type StateFeedWorkerMessage = StateFeedWorkerEvent | StateFeedWorkerResponse;
export class BrowserClientStorage
  extends ClientStorageLifetime
  implements ClientStorage
{
  constructor(
    private readonly stateFeedWorkerFactory: StateFeedWorkerFactory = () =>
      null,
    lifecycle?: AccountInvalidationSource,
  ) {
    super(lifecycle);
  }
  protected override onBindingRetired(): void {
    this.terminateStateFeedWorker();
  }

  /** Change-feed pull scheduler: single-flight with a trailing edge, so the
   *  HELLO anchor and SSE wakes never start parallel drains, and a wake that
   *  lands mid-drain still gets observed by one trailing round. */
  private readonly profileNamespacePull = new TrailingSingleFlight<
    number | undefined
  >((anchor) =>
    this.fenceRenderer(() => this.pullProfileNamespaceChangesInternal(anchor)),
  );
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
        typeof (
          data as {
            reason?: unknown;
          }
        ).reason === 'string'
          ? (
              data as {
                reason: string;
              }
            ).reason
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
  }
  private stateFeedWorker: Worker | null = null;
  private stateFeedWorkerRequestId = 0;
  private readonly stateFeedWorkerPending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }
  >();
  /** The currently-open database promise (resolves to the live handle), or null when no user / closed. */
  private dbPromise: Promise<IDBPDatabase<BrowserClientSchema>> | null = null;
  private messageResetPromise: Promise<void> | null = null;
  private readonly messageCommitTails = new Map<number, Promise<void>>();
  private accountResetPromise: Promise<IDBPDatabase<BrowserClientSchema> | null> | null =
    null;
  private accountResetUserId: string | null = null;
  private sessionCache: SessionCacheDescriptor | null = null;
  private sendStorage: Promise<BrowserSendOutboxStorage> | null = null;
  private downloadHistoryStorage: Promise<BrowserDownloadHistoryStorage> | null =
    null;
  private browserSendStorage(): Promise<BrowserSendOutboxStorage> {
    if (this.currentUserId === null) throw new Error('send db: no active user');
    this.sendStorage ??= BrowserSendOutboxStorage.open(
      `${this.dbName(this.currentUserId)}-pending-sends`,
    );
    return this.sendStorage;
  }
  async enqueuePendingSend(task: StoredSendTask): Promise<void> {
    return this.runAccountOperation(async () => {
      this.validatePendingSend(task);
      await (await this.browserSendStorage()).enqueue(task);
    });
  }
  async pendingSend(clientMessageId: string): Promise<StoredSendTask | null> {
    return this.runAccountOperation(
      async () =>
        (await (await this.browserSendStorage()).get(clientMessageId)) ?? null,
    );
  }
  async pendingSends(): Promise<StoredSendTask[]> {
    return this.runAccountOperation(async () =>
      (await this.browserSendStorage()).list(),
    );
  }
  async removePendingSend(clientMessageId: string): Promise<void> {
    return this.runAccountOperation(async () =>
      (await this.browserSendStorage()).remove(clientMessageId),
    );
  }
  async clearPendingSends(): Promise<void> {
    return this.runAccountOperation(async () =>
      (await this.browserSendStorage()).clear(),
    );
  }
  private async closeSendStorage(): Promise<void> {
    const opening = this.sendStorage;
    this.sendStorage = null;
    if (opening) (await opening).close();
  }
  private browserDownloadHistory(): Promise<BrowserDownloadHistoryStorage> {
    if (this.currentUserId === null)
      throw new Error('download history: no active user');
    this.downloadHistoryStorage ??= BrowserDownloadHistoryStorage.open(
      `${this.dbName(this.currentUserId)}-download-history`,
    );
    return this.downloadHistoryStorage;
  }
  async putDownloadRecord(record: StoredDownloadRecord): Promise<void> {
    return this.runAccountOperation(async () =>
      (await this.browserDownloadHistory()).put(record),
    );
  }
  async downloadRecords(): Promise<StoredDownloadRecord[]> {
    return this.runAccountOperation(async () =>
      (await this.browserDownloadHistory()).list(),
    );
  }
  async removeDownloadRecord(id: string, _deleteFile = false): Promise<void> {
    return this.runAccountOperation(async () => {
      await (await this.browserDownloadHistory()).remove(id);
    });
  }
  async clearDownloadRecords(_deleteFiles: boolean): Promise<void> {
    return this.runAccountOperation(async () => {
      await (await this.browserDownloadHistory()).clear();
    });
  }
  async openDownloadRecord(_id: string): Promise<void> {
    return this.runAccountOperation(async () => {
      throw new Error('browser downloads are opened by the browser');
    });
  }
  private async closeDownloadHistory(): Promise<void> {
    const opening = this.downloadHistoryStorage;
    this.downloadHistoryStorage = null;
    if (opening) (await opening).close();
  }
  private sessionCacheUserId: string | null = null;
  private cacheBindingOperations = 0;
  /** Bind UUID names only after the owning session has closed its old resources. */
  bindSessionCache(value: SessionCacheDescriptor): void {
    const descriptor = restoreSessionCacheDescriptor(value);
    if (this.sessionCache?.id === descriptor.id) return;
    if (
      this.currentUserId !== null ||
      this.dbPromise ||
      this.accountResetPromise ||
      this.messageResetPromise ||
      this.cacheBindingOperations !== 0
    ) {
      throw new Error('webdb: close session resources before rebinding cache');
    }
    this.sessionCache = descriptor;
    this.sessionCacheUserId = null;
  }
  /** Initialize UUID-owned tables before HELLO identifies the account. No user handle is published. */
  async initializeSessionCache(): Promise<void> {
    return this.fenceRenderer(() => this.prepareSessionCache(false));
  }
  /** Explicit recovery discards even structurally valid caches with corrupt account facts. */
  async recreateSessionCache(): Promise<void> {
    await this.prepareSessionCache(true);
  }
  private async prepareSessionCache(recreate: boolean): Promise<void> {
    const descriptor = this.sessionCache;
    if (!descriptor || !idbAvailable()) {
      throw new Error('webdb: session cache initialization unavailable');
    }
    if (
      this.currentUserId !== null ||
      this.accountResetPromise ||
      this.cacheBindingOperations
    ) {
      throw new Error(
        'webdb: session resources must be closed before initialization',
      );
    }
    this.cacheBindingOperations += 1;
    this.retireBinding();
    const binding = this.binding;
    try {
      await this.closeHandles();
      if (recreate) {
        await deleteDB(`${descriptor.indexedDbName}-pending-sends`);
        await deleteDB(`${descriptor.indexedDbName}-download-history`);
        await deleteDB(descriptor.indexedDbName);
      }
      // Terminal recovery may discard resources, but never prepares a successor runtime.
      if (this.rendererEnded) return;
      const opened = await Promise.allSettled([
        this.openValidatedOrRecreate(descriptor.indexedDbName),
      ]);
      for (const result of opened) {
        if (result.status === 'fulfilled') result.value.close();
      }
      for (const result of opened) {
        if (result.status === 'rejected') throw result.reason;
      }
      if (this.isStaleBinding(binding))
        throw new Error('webdb: obsolete session initialization');
    } finally {
      this.cacheBindingOperations -= 1;
    }
  }
  private admitSessionUser(userId: string): void {
    if (!this.sessionCache) return;
    if (
      this.sessionCacheUserId !== null &&
      this.sessionCacheUserId !== userId
    ) {
      throw new Error('webdb: login cache is bound to another user');
    }
    this.sessionCacheUserId = userId;
  }
  /** Cache names come exclusively from the bound login-session descriptor; there is no
   *  fallback naming scheme, so an unbound open fails instead of touching unknown files. */
  private dbName(_userId: string): string {
    return this.requireSessionCache().indexedDbName;
  }
  private requireSessionCache(): SessionCacheDescriptor {
    const cache = this.sessionCache;
    if (!cache)
      throw new Error('webdb: no login-session cache is bound to this handle');
    return cache;
  }
  /** Whether `navigator.storage.persist()` has been requested for this origin. */
  private persistedRequested = false;
  /**
   * Open (or reuse) the per-user database. Safe to call repeatedly; returns the live handle promise
   * (null when IndexedDB is unavailable — prerender / SSR). Driven by the session owner (UserService).
   */
  async openForUser(
    userId: string,
  ): Promise<IDBPDatabase<BrowserClientSchema> | null> {
    return this.fenceRenderer(() => this.openForUserInternal(userId));
  }
  private async openForUserInternal(
    userId: string,
  ): Promise<IDBPDatabase<BrowserClientSchema> | null> {
    this.assertAppDataActive();
    this.admitSessionUser(userId);
    if (!idbAvailable()) return null;
    if (this.accountResetPromise) await this.accountResetPromise;
    this.assertAppDataActive();
    const binding = this.binding;
    if (this.currentUserId === userId && this.dbPromise) {
      const db = await this.dbPromise;
      this.assertAppDataActive();
      return db;
    }
    if (this.currentUserId != null && this.currentUserId !== userId) {
      await this.closeAndDelete(this.currentUserId);
    }
    this.assertAppDataActive();
    this.currentUserId = userId;
    this.dbPromise = this.openValidatedOrRecreate(this.dbName(userId));
    try {
      const db = await this.dbPromise;
      if (this.isStaleBinding(binding) || this.currentUserId !== userId) {
        db.close();
        throw new Error('webdb: stale open discarded');
      }
      this.activateBinding();
      void this.requestPersistence();
      this.ready.set(true);
      return db;
    } catch (e) {
      this.dbPromise = null;
      this.ready.set(false);
      throw e;
    }
  }
  /** Cold-start path: never create or replace a cache; allow additive upgrades. */
  async openExistingForUser(
    userId: string,
  ): Promise<IDBPDatabase<BrowserClientSchema> | null> {
    return this.fenceRenderer(() => this.openExistingForUserInternal(userId));
  }
  private async openExistingForUserInternal(
    userId: string,
  ): Promise<IDBPDatabase<BrowserClientSchema> | null> {
    this.assertAppDataActive();
    this.admitSessionUser(userId);
    if (!idbAvailable()) return null;
    if (this.accountResetPromise) await this.accountResetPromise;
    this.assertAppDataActive();
    const binding = this.binding;
    if (this.currentUserId === userId && this.dbPromise) {
      const db = await this.dbPromise;
      this.assertAppDataActive();
      return db;
    }
    if (this.currentUserId != null && this.currentUserId !== userId)
      await this.close();
    this.assertAppDataActive();
    this.currentUserId = userId;
    this.dbPromise = this.openExistingCore(this.dbName(userId));
    try {
      const db = await this.dbPromise;
      if (this.isStaleBinding(binding) || this.currentUserId !== userId) {
        db.close();
        throw new Error('webdb: stale existing-cache open discarded');
      }
      this.activateBinding();
      this.ready.set(true);
      return db;
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  /** Fresh-login path: explicitly drop the browser account database, then initialize the current
   * schema. Authentication remains valid; only rebuildable local data is replaced. */
  async recreateForUser(
    userId: string,
  ): Promise<IDBPDatabase<BrowserClientSchema> | null> {
    this.admitSessionUser(userId);
    if (!idbAvailable()) return null;
    if (this.accountResetPromise) {
      if (this.accountResetUserId === userId) return this.accountResetPromise;
      await this.accountResetPromise;
    }
    this.retireBinding();
    this.accountResetUserId = userId;
    const binding = this.binding;
    const reset = this.doRecreateForUser(userId, binding);
    this.accountResetPromise = reset;
    try {
      return await reset;
    } finally {
      if (this.accountResetPromise === reset) this.accountResetPromise = null;
      if (this.accountResetUserId === userId) this.accountResetUserId = null;
    }
  }
  private async doRecreateForUser(
    userId: string,
    binding: ClientCacheBinding,
  ): Promise<IDBPDatabase<BrowserClientSchema> | null> {
    await this.closeHandles();
    await deleteDB(`${this.dbName(userId)}-pending-sends`);
    await deleteDB(this.dbName(userId));
    if (this.isStaleBinding(binding) || this.rendererEnded) return null;
    this.currentUserId = userId;
    const core = this.openValidatedOrRecreate(this.dbName(userId));
    this.dbPromise = core;
    const db = await core;
    if (this.isStaleBinding(binding) || this.currentUserId !== userId) {
      db.close();
      return null;
    }
    this.activateBinding();
    this.ready.set(true);
    void this.requestPersistence();
    return db;
  }
  private async databaseExists(name: string): Promise<boolean> {
    const factory = indexedDB as IDBFactory & {
      databases?: () => Promise<
        Array<{
          name?: string;
        }>
      >;
    };
    if (!factory.databases)
      throw new LocalCacheUnavailableError(
        'IndexedDB database enumeration is unavailable',
      );
    return (await factory.databases()).some(
      (database) => database.name === name,
    );
  }
  private async openExistingCore(
    name: string,
  ): Promise<IDBPDatabase<BrowserClientSchema>> {
    if (!(await this.databaseExists(name)))
      throw new LocalCacheUnavailableError(`missing local cache: ${name}`);
    // Omitting a version preserves the physical format. Abort accidental creation
    // if another context deleted the cache after enumeration.
    let creationRefused = false;
    let db: IDBPDatabase<BrowserClientSchema>;
    try {
      db = await openPreservingFormat(name, () => {
        creationRefused = true;
      });
    } catch (error) {
      if (isUnreadableCache(error, creationRefused))
        throw unreadableCache(name, error);
      throw new LocalCacheUnavailableError(`unreadable local cache: ${name}`);
    }
    if (db.version === 3 || db.version === 4) db = await this.upgradeCache(db);
    this.observeCacheDeletion(db);
    if (db.version !== IDB_FORMAT_VERSION) {
      db.close();
      throw new LocalCacheVersionMismatchError(name);
    }
    if (!db.objectStoreNames.contains('accountState')) {
      db.close();
      throw invalidCache(name);
    }
    if (await this.isCurrentSchema(db)) {
      return db;
    }
    db.close();
    throw invalidCache(name);
  }
  /** Version 3 already has all message and account data. Never rebuild on upgrade failure. */
  private async upgradeCache(db: IDBPDatabase<BrowserClientSchema>) {
    db.close();
    return openDB<BrowserClientSchema>(db.name, IDB_FORMAT_VERSION, {
      upgrade(next, oldVersion, _version, tx) {
        if (oldVersion !== 3 && oldVersion !== 4) {
          // The cache disappeared or was replaced between opens.
          void tx.done.catch(() => undefined);
          tx.abort();
          return;
        }
        if (oldVersion === 3) {
          next.createObjectStore('quoteEvidence');
          tx.objectStore('messages').createIndex('byLocalOrigin', [
            'threadId', 'seq', 'publisherNamespaceId', 'originSeq',
          ]);
        }
        // Fold legacy history hints into the feed target once, atomically.
        const targets = tx.objectStore('threadResourceSync');
        const migrate = async () => {
          let cursor = await tx.objectStore('threads').openCursor();
          while (cursor) {
            const row = cursor.value;
            if ('messageHead' in row) {
              const { messageHead, ...thread } = row;
              const id = thread.threadId;
              if (messageHead != null) {
                await targets.put(advanceThreadResourceTargets(
                  await targets.get(id), id, { messageEndSeq: readMessageEndSeq(messageHead) },
                ));
              }
              await cursor.update(thread);
            }
            cursor = await cursor.continue();
          }
        };
        void tx.done.catch(() => undefined);
        void migrate().catch(() => tx.abort());
      },
    });
  }
  private async openValidatedOrRecreate(
    name: string,
  ): Promise<IDBPDatabase<BrowserClientSchema>> {
    const binding = this.binding;
    let existing: IDBPDatabase<BrowserClientSchema> | undefined;
    try {
      existing = await openDB<BrowserClientSchema>(name);
    } catch {
      // Unreadable caches follow the same one-shot rebuild as obsolete formats.
    }
    if (existing?.version === 3 || existing?.version === 4)
      existing = await this.upgradeCache(existing);
    const valid =
      existing?.version === IDB_FORMAT_VERSION &&
      (await this.isCurrentSchema(existing));
    if (this.isStaleBinding(binding)) {
      existing?.close();
      throw new Error('webdb: cache invalidated during schema validation');
    }
    if (valid && existing) {
      this.observeCacheDeletion(existing);
      return existing;
    }
    existing?.close();
    await this.closeSendStorage();
    await this.closeDownloadHistory();
    await deleteDB(`${name}-pending-sends`);
    await deleteDB(`${name}-download-history`);
    await deleteDB(name);
    if (this.isStaleBinding(binding))
      throw new Error('webdb: stale cache recreation discarded');
    const db = await this.createCurrentSchema(name);
    this.observeCacheDeletion(db);
    return db;
  }
  private async isCurrentSchema(
    db: IDBPDatabase<BrowserClientSchema>,
  ): Promise<boolean> {
    const required = [
      'profileNamespaces',
      'profileNamespaceTombs',
      'profileTombs',
      'profiles',
      'profileAvatarBlobs',
      'threads',
      'threadResourceSync',
      'messages',
      'quoteEvidence',
      'messageRanges',
      'groupMeta',
      'threadPreviews',
      'accountState',
    ] as const;
    if (required.some((store) => !db.objectStoreNames.contains(store)))
      return false;
    if (db.objectStoreNames.length !== required.length) return false;
    try {
      const state = await db.get('accountState', 'account');
      return (
        !!state &&
        Number.isSafeInteger(state.stateFeedTarget) &&
        state.stateFeedTarget >= 0 &&
        db.transaction('accountState').store.keyPath === null &&
        db.transaction('messages').store.indexNames.contains('byOrigin') &&
        db.transaction('messages').store.indexNames.contains('byLocalOrigin') &&
        db
          .transaction('messageRanges')
          .store.indexNames.contains('byThreadRight')
      );
    } catch {
      return false;
    }
  }
  private createCurrentSchema(
    name: string,
  ): Promise<IDBPDatabase<BrowserClientSchema>> {
    return openDB<BrowserClientSchema>(name, IDB_FORMAT_VERSION, {
      upgrade(db, oldVersion, _newVersion, transaction) {
        if (oldVersion !== 0)
          throw new Error('cache recreation expected an empty IndexedDB');
        db.createObjectStore('profiles', {
          keyPath: [
            'publisherNamespaceId',
            'profileNamespaceId',
            'account',
            'profileRev',
          ],
        });
        db.createObjectStore('profileNamespaces', {
          keyPath: ['publisherNamespaceId', 'profileNamespaceId'],
        });
        db.createObjectStore('profileNamespaceTombs', {
          keyPath: ['publisherNamespaceId', 'profileNamespaceId'],
        });
        db.createObjectStore('profileTombs', {
          keyPath: ['publisherNamespaceId', 'profileNamespaceId', 'account'],
        });
        db.createObjectStore('profileAvatarBlobs', { keyPath: 'digest' });
        db.createObjectStore('threads', { keyPath: 'threadId' }).createIndex(
          'byFeed',
          'threadFeedId',
          { unique: true },
        );
        db.createObjectStore('threadResourceSync', { keyPath: 'threadId' });
        const messages = db.createObjectStore('messages', {
          keyPath: ['threadId', 'seq'],
        });
        messages.createIndex('byOrigin', [
          'threadId',
          'publisherNamespaceId',
          'originSeq',
        ]);
        messages.createIndex('byLocalOrigin', [
          'threadId',
          'seq',
          'publisherNamespaceId',
          'originSeq',
        ]);
        db.createObjectStore('quoteEvidence');
        const ranges = db.createObjectStore('messageRanges', {
          keyPath: ['threadId', 'left'],
        });
        ranges.createIndex('byThreadRight', ['threadId', 'right']);
        db.createObjectStore('threadPreviews', { keyPath: 'threadId' });
        db.createObjectStore('groupMeta', { keyPath: 'threadId' });
        db.createObjectStore('accountState');
        transaction.objectStore('accountState').put(
          {
            selfProfile: null,
            selfIdentity: null,
            composerDrafts: [],
            threadFeedCursor: null,
            stateFeedId: null,
            stateFeedFullThrough: null,
            stateFeedTarget: 0,
            profileNamespaceChangeEndId: null,
            intentRequestEndId: null,
            intentRequestReadId: null,
            intentRequestOptimisticReadId: null,
          },
          'account',
        );
      },
    });
  }
  /** Close and physically delete the given user's database (logout / account switch). The synchronous
   *  head nulls `currentUserId` too, so a `db()` call racing in before the new user's effect re-fires
   *  cannot re-open THIS user's database via the stale id (`db()`'s lazy re-open reads `currentUserId`).
   *  The actual handle close + on-disk delete are awaited below. */
  closeAndDelete(userId: string): Promise<void> {
    this.admitSessionUser(userId);
    this.cacheBindingOperations += 1;
    return this.doCloseAndDelete(userId).finally(() => {
      this.cacheBindingOperations -= 1;
    });
  }
  private async doCloseAndDelete(userId: string): Promise<void> {
    this.retireBinding();
    const closing = this.dbPromise;
    this.dbPromise = null;
    this.currentUserId = null;
    this.ready.set(false);
    if (closing) {
      try {
        (await closing).close();
      } catch {
        /* already closed */
      }
    }
    // A reset may be waiting for the handles captured above to close before its deleteDB resolves. Close
    // them first, then join the reset; reversing this order deadlocks logout against full recreation.
    if (this.accountResetPromise) {
      try {
        await this.accountResetPromise;
      } catch {
        /* deletion below remains authoritative */
      }
    }
    await this.closeSendStorage();
    await this.closeDownloadHistory();
    if (idbAvailable()) {
      await deleteDB(`${this.dbName(userId)}-pending-sends`);
      await deleteDB(`${this.dbName(userId)}-download-history`);
      await deleteDB(this.dbName(userId));
    }
  }
  /** Close the live WebView handle without deleting durable data (normal app/page teardown). */
  close(): Promise<void> {
    this.cacheBindingOperations += 1;
    return this.doClose().finally(() => {
      this.cacheBindingOperations -= 1;
    });
  }
  private async doClose(): Promise<void> {
    this.retireBinding();
    const closing = this.dbPromise;
    this.dbPromise = null;
    this.currentUserId = null;
    this.ready.set(false);
    await this.closeSendStorage();
    await this.closeDownloadHistory();
    if (closing) {
      try {
        (await closing).close();
      } catch {
        /* already closed */
      }
    }
  }
  private async closeHandles(): Promise<void> {
    await this.closeSendStorage();
    await this.closeDownloadHistory();
    const closing = this.dbPromise;
    this.dbPromise = null;
    this.currentUserId = null;
    this.ready.set(false);
    if (closing) {
      try {
        (await closing).close();
      } catch {
        /* already closed */
      }
    }
  }
  /**
   * Low-level handle access for storage internals and fixture setup. Acquisition is
   * lifetime-checked; a retained IDB handle is not a managed operation. Production
   * callers must use the typed storage methods so the entire operation is drained.
   * Rejects when there is no open DB or the renderer lifetime has ended.
   */
  async db(): Promise<IDBPDatabase<BrowserClientSchema>> {
    return this.runAccountOperation(() => this.databaseHandle());
  }
  /** Handle access for explicit maintenance only; business operations use db(). */
  private async databaseHandle(): Promise<IDBPDatabase<BrowserClientSchema>> {
    if (this.dbPromise) return this.dbPromise;
    if (this.currentUserId != null && idbAvailable()) {
      const db = await this.openForUser(this.currentUserId);
      if (!db) throw new Error('webdb: unavailable');
      return db;
    }
    throw new Error('webdb: no user / unavailable');
  }
  private async withMessageThreadCommit<T>(
    threadId: number,
    operation: () => Promise<T>,
    lifetime?: AbortSignal,
  ): Promise<T> {
    const previous = this.messageCommitTails.get(threadId) ?? Promise.resolve();
    const userId = this.currentUserId;
    const binding = this.requireAdmittedBinding();
    const signal = lifetime
      ? AbortSignal.any([binding.signal, lifetime])
      : binding.signal;
    const admitted = () => {
      this.assertAppDataActive();
      if (
        signal.aborted ||
        this.isStaleBinding(binding) ||
        userId !== this.currentUserId
      )
        throw new Error('message cache lifetime expired');
      return operation();
    };
    const commit = () =>
      typeof navigator !== 'undefined' && navigator.locks
        ? navigator.locks.request(
            `soms-message-commit-${userId}-${threadId}`,
            { signal },
            admitted,
          )
        : admitted();
    const run = previous.then(commit, commit);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.messageCommitTails.set(threadId, tail);
    try {
      return await run;
    } finally {
      if (this.messageCommitTails.get(threadId) === tail)
        this.messageCommitTails.delete(threadId);
    }
  }
  /** Number of cached message rows for the active user. Coverage/thread-sync-state rows are deliberately excluded. */
  async countCachedMessages(): Promise<number> {
    return this.runMessageOperation(async () => {
      const tx = (await this.db()).transaction('messages', 'readonly');
      let count = 0;
      let cursor = await tx.store.openCursor();
      while (cursor) {
        if (isCachedMessageBody(cursor.value)) count++;
        cursor = await cursor.continue();
      }
      await tx.done;
      return count;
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
    const tx = (await this.databaseHandle()).transaction(
      ['messages', 'messageRanges', 'quoteEvidence'],
      'readwrite',
    );
    await this.evictMessageBodies(tx.objectStore('messages'));
    await tx.objectStore('messageRanges').clear();
    await this.evictQuoteEvidence(tx.objectStore('quoteEvidence'));
    await tx.done;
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
      const tx = (await this.db()).transaction(
        'threadResourceSync',
        'readonly',
      );
      const states = await tx.store.getAll();
      await tx.done;
      return states.map((state) => ({
        threadId: state.threadId,
        tombstoneEndSeq: state.tombstoneEndSeq,
        groupMetaFeedEndId: state.groupMetaFeedEndId,
      }));
    });
  }
  async getPendingThreadResourceWork(): Promise<{
    tombThreadIds: number[];
    metaThreadIds: number[];
  }> {
    return this.runAccountOperation(async () => {
      const tx = (await this.db()).transaction(
        ['threads', 'groupMeta', 'threadResourceSync'],
        'readonly',
      );
      const [states, metas, targets] = await Promise.all([
        tx.objectStore('threads').getAll(),
        tx.objectStore('groupMeta').getAll(),
        tx.objectStore('threadResourceSync').getAll(),
      ]);
      const targetByThread = new Map(
        targets.map((target) => [target.threadId, target]),
      );
      await tx.done;
      const metaByThread = new Map(metas.map((meta) => [meta.threadId, meta]));
      const tombThreadIds: number[] = [];
      const metaThreadIds: number[] = [];
      for (const state of states) {
        const target = targetByThread.get(state.threadId);
        if (!target) continue;
        if (state.deletedHwm < target.tombstoneEndSeq) {
          tombThreadIds.push(state.threadId);
        }
        if (state.type === 'GROUP') {
          const meta = metaByThread.get(state.threadId);
          if (
            meta &&
            (meta.recoveryThrough !== null ||
              BigInt(meta.groupMetaFeedId) < BigInt(target.groupMetaFeedEndId))
          ) {
            metaThreadIds.push(state.threadId);
          }
        }
      }
      return { tombThreadIds, metaThreadIds };
    });
  }
  async getThreadStates(): Promise<LocalThreadAttention[]> {
    return this.runAccountOperation(async () => {
      const tx = (await this.db()).transaction(
        ['threads', 'threadPreviews', 'threadResourceSync'],
        'readonly',
      );
      const targets = new Map(
        (await tx.objectStore('threadResourceSync').getAll()).map((row) => [
          row.threadId,
          row,
        ]),
      );
      const [states, previews] = await Promise.all([
        tx.objectStore('threads').getAll(),
        tx.objectStore('threadPreviews').getAll(),
      ]);
      await tx.done;
      const byThread = new Map(previews.map((row) => [row.threadId, row]));
      return states.map((state) =>
        withStoredPreview(
          state,
          byThread.get(state.threadId),
          targets.get(state.threadId),
        ),
      );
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
      const tx = (await this.db()).transaction(
        [
          'threads',
          'threadPreviews',
          'accountState',
          'threadResourceSync',
          'profiles',
          'groupMeta',
        ],
        'readonly',
      );
      const stored = await tx.objectStore('accountState').get('account');
      if (!stored || (stored.threadFeedCursor ?? 0) < through)
        throw new Error('conversation target exceeds committed cursor');
      const rows =
        after === through
          ? []
          : await tx
              .objectStore('threads')
              .index('byFeed')
              .getAll(IDBKeyRange.bound(after, through, true, false), take + 1);
      const hasMore = rows.length > take;
      const selected = rows.slice(0, take);
      const items = await Promise.all(
        selected.map(async (row) => {
          const profile =
            row.profileRev > 0
              ? await tx
                  .objectStore('profiles')
                  .get([
                    row.publisherNamespaceId,
                    0,
                    row.profileAccount,
                    row.profileRev,
                  ])
              : undefined;
          const targets = await tx
            .objectStore('threadResourceSync')
            .get(row.threadId);
          if (!targets)
            throw new Error('missing conversation resource coordinates');
          return restoreThread(
            row,
            { profile },
            await tx.objectStore('threadPreviews').get(row.threadId),
            row.type === 'GROUP'
              ? await tx.objectStore('groupMeta').get(row.threadId)
              : undefined,
            targets,
          );
        }),
      );
      await tx.done;
      return {
        items,
        hasMore,
        scannedThrough: hasMore
          ? selected[selected.length - 1].threadFeedId
          : through,
      };
    });
  }
  /** Serialize cursor consumers across page workers and the Push Service Worker. */
  async withStateFeedLock<T>(run: () => Promise<T>): Promise<T> {
    this.assertAppDataActive();
    const binding = this.requireAdmittedBinding();
    const userId = this.currentUserId;
    const guarded = () => {
      if (this.isStaleBinding(binding) || userId === null)
        throw new AccountCacheEndedError();
      return this.runAccountOperation(run);
    };
    return typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request(
          'soms-state-feed-' + userId,
          { signal: binding.signal },
          guarded,
        )
      : guarded();
  }
  async withThreadFeedLock<T>(run: () => Promise<T>): Promise<T> {
    this.assertAppDataActive();
    const binding = this.requireAdmittedBinding();
    const userId = this.currentUserId;
    const guarded = () => {
      if (this.isStaleBinding(binding) || userId === null)
        throw new AccountCacheEndedError();
      return this.runAccountOperation(run);
    };
    if (typeof navigator !== 'undefined' && navigator.locks)
      return navigator.locks.request(
        'soms-thread-feed-' + userId,
        { signal: binding.signal },
        guarded,
      );
    return guarded();
  }
  /** Another context deleting/rebuilding the account must invalidate this handle before any late write. */
  private observeCacheDeletion(db: IDBPDatabase<BrowserClientSchema>): void {
    db.addEventListener('versionchange', () => {
      db.close();
      void this.close();
    });
  }
  /** Only complete feed pages supply a cursor. */
  async mergeThreadStates(
    states: ThreadFeedSnapshot[],
    scannedThrough?: number,
  ): Promise<LocalThreadAttention[]> {
    return this.runAccountOperation(async () => {
      // Validate and copy before opening the transaction or yielding to other callers.
      const incoming = states.map((state) => {
        const snapshot = attentionSnapshot(
          mergeThreadAttention(undefined, state),
        )!;
        // Computing the single durable preview before opening IDB keeps malformed
        // pages from committing a partial structural row.
        const latest = snapshot.previews!.reduce<ThreadPreview | undefined>(
          (value, preview) =>
            !value || preview.seq > value.seq ? preview : value,
          undefined,
        );
        return {
          snapshot,
          latest: latest
            ? storeThreadPreview(snapshot.threadId, latest)
            : undefined,
        };
      });
      if (
        scannedThrough !== undefined &&
        (!Number.isInteger(scannedThrough) ||
          scannedThrough < 0 ||
          scannedThrough > 2147483647)
      )
        throw new Error('Invalid attention feed cursor');
      const tx = (await this.db()).transaction(
        [
          'threadPreviews',
          'threads',
          'groupMeta',
          'accountState',
          'threadResourceSync',
        ],
        'readwrite',
      );
      const store = tx.objectStore('threads');
      const previewStore = tx.objectStore('threadPreviews');
      const syncStateStore = tx.objectStore('accountState');
      const merged = new Map<number, LocalThreadAttention>();
      const commit = async (): Promise<LocalThreadAttention[]> => {
        let accountState = await syncStateStore.get('account');
        let accountStateDirty = false;
        for (const { snapshot, latest } of incoming) {
          const stored = await store.get(snapshot.threadId);
          if (stored) readDeletedHwm(stored.deletedHwm);
          if (
            stored &&
            (stored.type !== snapshot.type ||
              stored.publisherNamespaceId !== snapshot.publisherNamespaceId ||
              stored.profileAccount !== snapshot.profileAccount)
          )
            throw new Error('thread feed changed a conversation identity');
          const current = stored
            ? withStoredPreview(
                stored,
                await previewStore.get(snapshot.threadId),
                await tx
                  .objectStore('threadResourceSync')
                  .get(snapshot.threadId),
              )
            : undefined;
          const next = mergeThreadAttention(current, snapshot);
          if (next !== current) {
            const attention = threadAttentionFields(next);
            const targetStore = tx.objectStore('threadResourceSync');
            await targetStore.put(
              advanceThreadResourceTargets(
                await targetStore.get(next.threadId),
                next.threadId,
                { messageEndSeq: next.messageEndSeq },
              ),
            );
            const createdState = stored
              ? undefined
              : createLocalThreadState(next);
            await store.put(
              stored ? { ...stored, ...attention } : createdState!,
            );
            if (!stored && snapshot.type === 'GROUP') {
              await tx.objectStore('groupMeta').add({
                threadId: snapshot.threadId,
                ...createGroupMeta(),
              });
            }
            if (latest) await previewStore.put(latest);
            else await previewStore.delete(next.threadId);
          }
          merged.set(next.threadId, next);
        }
        if (scannedThrough !== undefined) {
          if (!accountState) throw new Error('missing account sync state');
          accountState = {
            ...accountState,
            threadFeedCursor: Math.max(
              accountState.threadFeedCursor ?? 0,
              scannedThrough,
            ),
          };
          accountStateDirty = true;
        }
        if (accountStateDirty && accountState) {
          await syncStateStore.put(accountState, 'account');
        }
        await tx.done;
        return [...merged.values()];
      };
      try {
        return await commit();
      } catch (error) {
        try {
          tx.abort();
        } catch {
          /* Transaction may already have aborted. */
        }
        await tx.done.catch(() => undefined);
        throw error;
      }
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
      const tx = (await this.db()).transaction(
        ['threads', 'threadPreviews', 'threadResourceSync'],
        'readwrite',
      );
      const stored = await tx.objectStore('threads').get(threadId);
      if (!stored) {
        await tx.done;
        throw new Error('cannot mark a thread read before its feed snapshot');
      }
      const current = withStoredPreview(
        stored,
        await tx.objectStore('threadPreviews').get(threadId),
        await tx.objectStore('threadResourceSync').get(threadId),
      );
      const next = advanceLocalAttentionRead(current, seq);
      if (next !== current)
        await tx.objectStore('threads').put({
          ...stored,
          ...threadAttentionFields(next),
        });
      await tx.done;
      return next;
    });
  }
  /** Explicit native initialization; browser initialization belongs to schema creation. */
  async initializeAccountState(): Promise<void> {
    return this.runAccountOperation(async () => {
      if (!(await (await this.db()).get('accountState', 'account'))) {
        throw new Error('missing account state');
      }
    });
  }
  /** Read the fixed account record, without generic key access. */
  async readAccountState(): Promise<AccountState> {
    return this.runAccountOperation(async () => {
      const state = await (await this.db()).get('accountState', 'account');
      if (!state) throw new Error('missing account sync state');
      return state;
    });
  }
  /** Persist the received-page read target, without performing network work. */
  async advanceIntentRequestRead(observedEndId: string): Promise<AccountState> {
    return this.runAccountOperation(async () => {
      const tx = (await this.db()).transaction('accountState', 'readwrite');
      const state = await tx.store.get('account');
      if (!state) throw new Error('missing account state');
      if (
        BigInt(observedEndId) > BigInt(state.intentRequestReadId ?? '0') &&
        BigInt(observedEndId) >
          BigInt(state.intentRequestOptimisticReadId ?? '0')
      )
        state.intentRequestOptimisticReadId = observedEndId;
      await tx.store.put(state, 'account');
      await tx.done;
      this.notificationTargetChanges.next({
        userId: Number(this.currentUserId),
        target: { kind: 'friend-requests' },
      });
      return state;
    });
  }
  /** Update only profile-owned fields; never overwrite synchronization progress. */
  async writeSelfProfile(profile: AccountSelfProfile): Promise<void> {
    return this.runAccountOperation(async () => {
      const tx = (await this.db()).transaction('accountState', 'readwrite');
      const state = await tx.store.get('account');
      if (!state) throw new Error('missing account state');
      await tx.store.put(
        {
          ...state,
          selfProfile: profile,
          selfIdentity: { account: profile.account },
        },
        'account',
      );
      await tx.done;
    });
  }
  /** Draft writes share the record, not the synchronization field ownership. */
  async writeComposerDrafts(drafts: AccountComposerDraft[]): Promise<void> {
    return this.runAccountOperation(async () => {
      const tx = (await this.db()).transaction('accountState', 'readwrite');
      const state = await tx.store.get('account');
      if (!state) throw new Error('missing account state');
      await tx.store.put({ ...state, composerDrafts: drafts }, 'account');
      await tx.done;
    });
  }
  async getThreads(): Promise<ConversationItem[]> {
    return this.runAccountOperation(() => this.getThreadsInternal());
  }
  private async getThreadsInternal(): Promise<ConversationItem[]> {
    const tx = (await this.db()).transaction(
      [
        'threads',
        'threadPreviews',
        'groupMeta',
        'profiles',
        'threadResourceSync',
      ],
      'readonly',
    );
    const threads = await tx.objectStore('threads').getAll();
    const restored = await Promise.all(
      threads.map(async (thread) => {
        const profile =
          thread.profileRev > 0
            ? await tx
                .objectStore('profiles')
                .get([
                  thread.publisherNamespaceId,
                  0,
                  thread.profileAccount,
                  thread.profileRev,
                ])
            : undefined;
        return restoreThread(
          thread,
          { profile },
          await tx.objectStore('threadPreviews').get(thread.threadId),
          thread.type === 'GROUP'
            ? await tx.objectStore('groupMeta').get(thread.threadId)
            : undefined,
          (await tx.objectStore('threadResourceSync').get(thread.threadId))!,
        );
      }),
    );
    await tx.done;
    return restored;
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
    const core = await this.db();
    const snapshotTx = core.transaction(
      ['threads', 'threadPreviews', 'threadResourceSync'],
      'readonly',
    );
    const stored = await snapshotTx.objectStore('threads').get(threadId);
    const preview = await snapshotTx
      .objectStore('threadPreviews')
      .get(threadId);
    const targets = await snapshotTx
      .objectStore('threadResourceSync')
      .get(threadId);
    await snapshotTx.done;
    if (!stored)
      throw new Error('cannot reproject thread attention before state exists');
    const state = withStoredPreview(stored, preview, targets);
    const projection = projectThreadAttention(state);
    const result: ThreadAttentionProjection = {
      threadId,
      lastReadSeq: projection.lastReadSeq,
      unreadCount: projection.unreadCount,
      ...projectThreadPreview(preview),
    };
    return result;
  }
  /** Retain observed work before starting network requests; completion never clears it. */
  async advanceStateFeedTarget(target: number): Promise<void> {
    if (!Number.isSafeInteger(target) || target < 0)
      throw new Error('invalid state-feed target');
    await this.runAccountOperation(async () => {
      const tx = (await this.db()).transaction('accountState', 'readwrite');
      const state = await tx.store.get('account');
      if (!state) {
        tx.abort();
        await tx.done.catch(() => undefined);
        throw new Error('missing account sync state');
      }
      await tx.store.put(
        { ...state, stateFeedTarget: Math.max(state.stateFeedTarget, target) },
        'account',
      );
      await tx.done;
    });
  }
  /** Apply one compacted state-feed page and its cursor atomically. */
  async applyStateFeedPage(
    items: ClientStateFeedItem[],
    feedId: number,
    fullThrough?: number,
    target?: number,
  ): Promise<void> {
    await this.runAccountOperation(async () => {
      await this.applyStateFeedPageInternal(
        items,
        feedId,
        [],
        fullThrough,
        target,
      );
    });
  }
  /** Apply one fetched Group Meta page and advance its durable scan cursor atomically.
   *  Resolves with the Group Meta facts the page materialized into the thread row, or
   *  null when the thread was skipped (non-group / read-only). */
  async applyGroupMetaPage(
    update: ClientGroupMetaApply,
  ): Promise<GroupMetaCommitPatch | null> {
    return this.runAccountOperation(async () => {
      const patches = await this.applyStateFeedPageInternal([], null, [update]);
      return patches[0] ?? null;
    });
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
    const result = await this.requestDbWorker<ProfileResolutionAttempt>({
      type: 'resolve-profile',
      userId,
      demand,
      ...(Object.hasOwn(options, 'evidence')
        ? { evidence: options.evidence }
        : {}),
    });
    if (!result) throw new Error('database worker unavailable');
    if (this.isStaleBinding(binding)) throw new AccountCacheEndedError();
    return result;
  }
  /** Resume durable resource heads after the feed executor reports a commit. */
  async schedulePendingResources(): Promise<void> {
    await this.runAccountOperation(async () => {
      if (this.currentUserId === null) throw new AccountCacheEndedError();
      await this.requestDbWorker<void>({
        type: 'schedule-pending-resources',
        userId: this.currentUserId,
      });
    });
  }
  private wakeTombstoneCutoff(threadId: number): void {
    // Only actual message write paths call this; deletion notifications never feed back.
    if (this.currentUserId !== null)
      void this.requestDbWorker<void>({
        type: 'tombstone-cutoff-grown',
        userId: this.currentUserId,
        threadId,
      })?.catch(() => undefined);
  }
  private requestDbWorker<T>(
    request: Record<string, unknown>,
    transfer: Transferable[] = [],
  ): Promise<T> | null {
    this.assertAppDataActive();
    if (!this.binding.admitted) throw new AccountCacheEndedError();
    if (!this.stateFeedWorker) {
      this.stateFeedWorker = this.stateFeedWorkerFactory();
      if (!this.stateFeedWorker) return null;
      const worker = this.stateFeedWorker;
      this.stateFeedWorker.onmessage = (
        event: MessageEvent<StateFeedWorkerMessage>,
      ) => {
        if (this.stateFeedWorker !== worker) return;
        const data = event.data;
        // Events carry a `type` discriminant; responses carry an `id`.
        if (!('type' in data)) {
          const pending = this.stateFeedWorkerPending.get(data.id);
          if (!pending) return;
          this.stateFeedWorkerPending.delete(data.id);
          if (data.ok) pending.resolve(data.result);
          else pending.reject(new Error(data.error));
          return;
        }
        if (data.type === 'profile-wake') {
          this.profileWake.next(data.wake);
          return;
        }
        if (data.type === 'message-db-committed') {
          if (data.userId === Number(this.currentUserId))
            this.messageDbCommitted.next(data);
          return;
        }
        if (data.type === 'tombstone-committed') {
          this.tombstoneCommitted.next({
            threadId: data.threadId,
            deletions: data.tombstones,
          });
          return;
        }
        if (data.type === 'thread-feed-committed') {
          this.deliverThreadFeedCompletion({
            userId: data.userId,
            feedId: data.feedId,
          });
          return;
        }
        if (data.type === 'group-meta-committed') {
          this.groupMetaCommitted.next({
            userId: data.userId,
            threadIds: data.threadIds,
            patches: data.patches,
          });
          return;
        }
        if (data.type === 'state-feed-committed') {
          this.stateFeedCommitted.next({ userId: data.userId });
          return;
        }
      };
      this.stateFeedWorker.onerror = (event) => {
        if (this.stateFeedWorker !== worker) return;
        const error = new Error(event.message || 'state-feed worker crashed');
        for (const pending of this.stateFeedWorkerPending.values())
          pending.reject(error);
        this.stateFeedWorkerPending.clear();
        this.stateFeedWorker?.terminate();
        this.stateFeedWorker = null;
        this.workerFailed.next();
      };
    }
    const id = ++this.stateFeedWorkerRequestId;
    return new Promise<T>((resolve, reject) => {
      this.stateFeedWorkerPending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      this.stateFeedWorker!.postMessage(
        {
          ...request,
          cacheDescriptor: this.sessionCache,
          id,
        },
        transfer,
      );
    });
  }
  private terminateStateFeedWorker(): void {
    if (!this.stateFeedWorker) return;
    this.stateFeedWorker.terminate();
    this.stateFeedWorker = null;
    const error = new Error('account cache lifetime expired');
    for (const pending of this.stateFeedWorkerPending.values())
      pending.reject(error);
    this.stateFeedWorkerPending.clear();
  }
  private async applyStateFeedPageInternal(
    items: ClientStateFeedItem[],
    feedId: number | null,
    groupMeta: readonly ClientGroupMetaApply[],
    fullThrough?: number,
    target?: number,
  ): Promise<GroupMetaCommitPatch[]> {
    const db = await this.db();
    const tx = db.transaction(
      [
        'threads',
        'groupMeta',
        'profileNamespaces',
        'profiles',
        'accountState',
        'threadResourceSync',
      ],
      'readwrite',
    );
    const patches: GroupMetaCommitPatch[] = [];
    try {
      for (const update of groupMeta) {
        const currentThread = await tx
          .objectStore('threads')
          .get(update.threadId);
        if (currentThread?.type !== 'GROUP') continue;
        const groupMetaStore = tx.objectStore('groupMeta');
        const meta = await groupMetaStore.get(update.threadId);
        if (!meta)
          throw new Error('stored group thread is missing its meta row');
        const recovering = meta.recoveryThrough !== null;
        for (const item of update.page.items) {
          if (item.operation === 'GROUP_ANNOUNCEMENT') {
            if (recovering) {
              meta.recoveryAnnouncementFeedId = String(item.feedId);
              meta.recoveryAnnouncementText = item.body.text;
              meta.recoveryAnnouncementCreatedAt = item.createdAt;
              meta.recoveryAnnouncementOriginCreatedAt = item.originCreatedAt;
            } else {
              meta.announcementFeedId = String(item.feedId);
              meta.announcementText = item.body.text;
              meta.announcementCreatedAt = item.createdAt;
              meta.announcementOriginCreatedAt = item.originCreatedAt;
            }
          } else if (recovering) {
            meta.recoveryMemberCount = item.body.memberCount;
          } else {
            meta.memberCount = item.body.memberCount;
          }
        }
        const next: StoredGroupMeta = {
          ...meta,
          groupMetaFeedId: update.page.scannedThrough,
        };
        if (
          recovering &&
          !update.page.hasMore &&
          update.page.scannedThrough === meta.recoveryThrough
        ) {
          next.memberCount = meta.recoveryMemberCount ?? 0;
          next.announcementFeedId = meta.recoveryAnnouncementFeedId ?? null;
          next.announcementText = meta.recoveryAnnouncementText ?? null;
          next.announcementCreatedAt =
            meta.recoveryAnnouncementCreatedAt ?? null;
          next.announcementOriginCreatedAt =
            meta.recoveryAnnouncementOriginCreatedAt ?? null;
          next.recoveryThrough = null;
          delete next.recoveryMemberCount;
          delete next.recoveryAnnouncementFeedId;
          delete next.recoveryAnnouncementText;
          delete next.recoveryAnnouncementCreatedAt;
          delete next.recoveryAnnouncementOriginCreatedAt;
        }
        await groupMetaStore.put(next);
        patches.push({
          threadId: update.threadId,
          groupMetaFeedId: next.groupMetaFeedId,
          memberCount: next.memberCount,
          announcementFeedId: next.announcementFeedId,
          announcementText: next.announcementText,
          announcementCreatedAt: next.announcementCreatedAt,
          announcementOriginCreatedAt: next.announcementOriginCreatedAt,
          groupMetaRecoveryThrough: next.recoveryThrough,
        });
      }
      const syncState = tx.objectStore('accountState');
      const state = await syncState.get('account');
      if (!state) throw new Error('missing account sync state');
      const targetStore = tx.objectStore('threadResourceSync');
      for (const rawOp of items) {
        const op = parseClientStateFeedItem(rawOp);
        if (op.type === 'REQUEST_HEAD') {
          const head = parseIncomingRequestHead(op.body);
          state.intentRequestEndId = head.requestEndId;
          state.intentRequestReadId = head.requestReadId;
          if (
            state.intentRequestOptimisticReadId !== null &&
            BigInt(head.requestReadId) >=
              BigInt(state.intentRequestOptimisticReadId)
          )
            state.intentRequestOptimisticReadId = null;
          continue;
        }
        await targetStore.put(
          advanceThreadResourceTargets(
            await targetStore.get(op.body.threadId),
            op.body.threadId,
            op.type === 'THREAD_TOMB_HEAD'
              ? { tombstoneEndSeq: op.body.tombstoneEndSeq }
              : { groupMetaFeedEndId: op.body.groupMetaFeedEndId },
          ),
        );
      }
      if (fullThrough !== undefined) {
        if (!Number.isSafeInteger(fullThrough) || fullThrough < 0)
          throw new Error('invalid state-feed full boundary');
        state.stateFeedFullThrough = Math.max(
          state.stateFeedFullThrough ?? 0,
          fullThrough,
        );
      }
      if (target !== undefined) {
        if (!Number.isSafeInteger(target) || target < 0)
          throw new Error('invalid state-feed target');
        state.stateFeedTarget = Math.max(state.stateFeedTarget, target);
      }
      if (feedId !== null) state.stateFeedId = feedId;
      await syncState.put(state, 'account');
      await tx.done;
      return patches;
    } catch (error) {
      // Application errors do not automatically abort an IndexedDB transaction.
      try {
        tx.abort();
      } catch {
        /* The transaction may already have aborted. */
      }
      await tx.done.catch(() => undefined);
      throw error;
    }
  }
  /** Cached bindings for the given pairs, in request order. Missing rows
   *  are simply absent from the result — callers demand-fill. */
  async getProfileNamespaceBindings(
    pairs: readonly ProfileNamespacePairKey[],
  ): Promise<ProfileNamespaceBinding[]> {
    return this.runAccountOperation(async () => {
      const db = await this.db();
      const rows: ProfileNamespaceBinding[] = [];
      for (const pair of pairs) {
        const row = await db.get('profileNamespaces', [
          pair.publisherNamespaceId,
          pair.profileNamespaceId,
        ]);
        if (row) rows.push(row);
      }
      return rows;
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
      const db = await this.db();
      const tx = db.transaction('profileNamespaces', 'readwrite');
      const store = tx.objectStore('profileNamespaces');
      for (const entry of entries) {
        const previous = await store.get([
          entry.publisherNamespaceId,
          entry.profileNamespaceId,
        ]);
        // A newer round's expiry must survive this round's stale answer.
        if ((previous?.changeSeq ?? 0) > roundEnd) continue;
        await store.put({
          ...entry,
          changeSeq: Math.max(previous?.changeSeq ?? 0, roundEnd),
          expired: entry.expired === true,
          refreshedAt: Date.now(),
        });
      }
      await tx.done;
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
      const db = await this.db();
      await db.put('profileNamespaceTombs', {
        publisherNamespaceId: pair.publisherNamespaceId,
        profileNamespaceId: pair.profileNamespaceId,
        createdAt: Date.now(),
      });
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
      const db = await this.db();
      await db.put('profileTombs', {
        publisherNamespaceId: key.publisherNamespaceId,
        profileNamespaceId: key.profileNamespaceId,
        account: key.account,
        createdAt: Date.now(),
      });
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
      const db = await this.db();
      const tx = db.transaction(
        ['profileNamespaces', 'accountState'],
        'readwrite',
      );
      const store = tx.objectStore('profileNamespaces');
      const touched: ProfileNamespacePairKey[] = [];
      for (const item of items) {
        const key: ProfileNamespacePairKey = {
          publisherNamespaceId: item.publisherNamespaceId,
          profileNamespaceId: item.profileNamespaceId,
        };
        const row = await store.get([
          key.publisherNamespaceId,
          key.profileNamespaceId,
        ]);
        if (row && row.expired && row.changeSeq >= item.changeId) continue; // stale replay
        await store.put(
          row
            ? { ...row, expired: true, changeSeq: item.changeId }
            : {
                ...key,
                domain: null,
                rootPublicKey: null,
                updateFeedId: 0,
                changeSeq: item.changeId,
                expired: true,
                status: 'ACTIVE',
                refreshedAt: 0,
              },
        );
        touched.push(key);
      }
      if (checkpoint !== undefined) {
        const syncState = tx.objectStore('accountState');
        const state = await syncState.get('account');
        if (!state) throw new Error('missing account sync state');
        await syncState.put(
          { ...state, profileNamespaceChangeEndId: checkpoint },
          'account',
        );
      }
      await tx.done;
      return touched;
    });
  }
  /** Client change-feed cursor, persisted in syncState. The HELLO anchor
   *  (`profileNamespaceChangeEndId`) enables the skip-pull fast path; a
   *  wake (SSE PROFILE_NAMESPACE_UPDATED) or a stale cursor triggers this
   *  pull. Single-flight through the shared TrailingSingleFlight primitive.
   */
  pullProfileNamespaceChanges(anchor?: number): Promise<void> {
    return this.fenceRenderer(() => this.profileNamespacePull.trigger(anchor));
  }
  private async pullProfileNamespaceChangesInternal(
    anchor: number | undefined,
  ): Promise<void> {
    const binding = this.binding;
    const assertCurrent = () => {
      this.assertAppDataActive();
      if (this.isStaleBinding(binding) || !binding.admitted)
        throw new AccountCacheEndedError();
    };
    const cursor =
      (await this.readAccountState()).profileNamespaceChangeEndId ?? 0;
    if (anchor !== undefined && anchor === cursor) return;
    let after = cursor;
    for (;;) {
      assertCurrent();
      const response = await fetch(
        `${apiPrefix()}/user/profile-namespace-feed?after=${after}&take=100`,
        { credentials: 'same-origin', signal: this.appDataSignal },
      );
      assertCurrent();
      if (!response.ok && response.status === 400 && after > 0) {
        // The server's coordinate space moved backwards (reset): resync
        // from the beginning.
        after = 0;
        continue;
      }
      if (!response.ok)
        throw new Error(
          `profile-namespace change feed HTTP ${response.status}`,
        );
      const envelope = (await response.json()) as {
        code?: number;
        data?: {
          items: Array<{
            publisherNamespaceId: number;
            profileNamespaceId: number;
            changeId: number;
          }>;
          scannedThrough: number;
          endId: number;
          hasMore: boolean;
        };
      };
      if (envelope.code !== 0 || !envelope.data)
        throw new Error('profile-namespace change feed failed');
      const page = envelope.data;
      assertCurrent();
      const touched = await this.applyProfileNamespaceChanges(
        page.items,
        page.scannedThrough,
      );
      // Facts (expiry + cursor) are committed before optional repository work.
      // Namespace convergence must never hold up the change-feed drain.
      if (touched.length) this.profileNamespaceWake.next(touched);
      if (!page.hasMore) return;
      after = page.scannedThrough;
    }
  }
  /** Resolves pairs through the server cache for demanded resolution and
   *  optional repository prefetch. Each pair is a single POST:
   *  READY answers are committed; PENDING answers (server planted a tomb,
   *  refresh scheduled) are skipped — a later wake re-resolves them. A
   *  failure leaves the expired row in place; the next wake retries. */
  async resolveProfileNamespacePairs(
    pairs: readonly ProfileNamespacePairKey[],
    roundEnd: number,
  ): Promise<{
    pending: ProfileNamespacePairKey[];
    failed: ProfileNamespacePairKey[];
    unrecoverable: ProfileNamespacePairKey[];
  }> {
    this.assertAppDataActive();
    // Network resolution is not a database lease. Only its eventual writes join
    // the drain; close must not wait for an unrelated HTTP response.
    const result = await this.resolveProfileNamespacePairsInternal(
      pairs,
      roundEnd,
    );
    this.assertAppDataActive();
    return result;
  }
  private async resolveProfileNamespacePairsInternal(
    pairs: readonly ProfileNamespacePairKey[],
    roundEnd: number,
  ): Promise<{
    pending: ProfileNamespacePairKey[];
    failed: ProfileNamespacePairKey[];
    unrecoverable: ProfileNamespacePairKey[];
  }> {
    const binding = this.binding;
    const userId = this.currentUserId;
    const assertCurrentAccount = () => {
      if (this.isStaleBinding(binding) || userId !== this.currentUserId)
        throw new AccountCacheEndedError();
    };
    const pending: ProfileNamespacePairKey[] = [];
    const failed: ProfileNamespacePairKey[] = [];
    const unrecoverable: ProfileNamespacePairKey[] = [];
    for (const pair of pairs) {
      try {
        assertCurrentAccount();
        const response = await fetch(
          `${apiPrefix()}/profile-namespaces/resolve`,
          {
            method: 'POST',
            credentials: 'same-origin',
            signal: this.appDataSignal,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(pair),
          },
        );
        if (!response.ok)
          throw new Error(`profile-namespace resolve HTTP ${response.status}`);
        const envelope = (await response.json()) as {
          code?: number;
          data?:
            | {
                status: 'READY';
                entry: {
                  publisherNamespaceId: number;
                  profileNamespaceId: number;
                  domain: string | null;
                  rootPublicKey: string | null;
                  updateFeedId: number;
                  expired: boolean;
                  status: 'ACTIVE' | 'ARCHIVED';
                };
              }
            | {
                status: 'PENDING';
              };
        };
        assertCurrentAccount();
        if (envelope.code === BusinessCode.FEDERATION_NAMESPACE_UNRECOVERABLE) {
          await this.runAccountOperation(async () => {
            assertCurrentAccount();
            await this.writeProfileNamespaceTomb(pair);
          });
          unrecoverable.push(pair);
          continue;
        }
        if (envelope.code !== 0 || !envelope.data)
          throw new Error('profile-namespace resolve failed');
        if (envelope.data.status === 'PENDING') {
          pending.push(pair);
          continue;
        }
        const entry = envelope.data.entry;
        await this.runAccountOperation(async () => {
          assertCurrentAccount();
          await this.commitProfileNamespaceBindings([entry], roundEnd);
        });
      } catch (error) {
        this.assertAppDataActive();
        // A failed request is not PENDING — the server never acknowledged
        // it. The repository can retry on the next demand or wake;
        // failed pairs are reported back
        // instead of being silently swallowed.
        console.warn(
          '[profile-namespace] resolve failed for pair',
          pair,
          error,
        );
        failed.push(pair);
      }
    }
    return { pending, failed, unrecoverable };
  }
  async getProfile(
    demand: ProfileDemand,
  ): Promise<ProfileSnapshot | undefined> {
    return this.runAccountOperation(async () => {
      return (await this.db()).get('profiles', [
        demand.publisherNamespaceId,
        demand.target.profileNamespaceId,
        demand.target.account,
        demand.target.rev,
      ]);
    });
  }
  async profileDemandForDemand(demand: ProfileDemand): Promise<ProfileDemand> {
    return demand;
  }
  async groupAccountForThread(threadId: number): Promise<string> {
    return this.runAccountOperation(async () => {
      const state = await (await this.db()).get('threads', threadId);
      if (state?.type !== 'GROUP')
        throw new Error('Group thread is not locally available');
      return state.profileAccount;
    });
  }
  /** Resolve a demand to an already materialized local snapshot. */
  async findProfileForDemand(
    demand: ProfileDemand,
  ): Promise<ProfileSnapshot | undefined> {
    return this.runAccountOperation(async () => {
      return (await this.db()).get('profiles', [
        demand.publisherNamespaceId,
        demand.target.profileNamespaceId,
        demand.target.account,
        demand.target.rev,
      ]);
    });
  }
  /** Open a fixed full-recovery window and reset its durable scan cursor. */
  async beginGroupMetaRecovery(
    threadId: number,
    through: string,
  ): Promise<void> {
    if (!/^(0|[1-9]\d*)$/.test(through))
      throw new Error('invalid group-meta recovery boundary');
    await this.runAccountOperation(async () => {
      const tx = (await this.db()).transaction(
        ['threads', 'groupMeta'],
        'readwrite',
      );
      const thread = await tx.objectStore('threads').get(threadId);
      if (thread?.type !== 'GROUP') {
        await tx.done;
        return;
      }
      const previousMeta = await tx.objectStore('groupMeta').get(threadId);
      if (!previousMeta)
        throw new Error('stored group thread is missing its meta row');
      await tx.objectStore('groupMeta').put({
        ...previousMeta,
        groupMetaFeedId: '0',
        recoveryThrough: through,
        recoveryMemberCount: 0,
        recoveryAnnouncementFeedId: null,
        recoveryAnnouncementText: null,
        recoveryAnnouncementCreatedAt: null,
        recoveryAnnouncementOriginCreatedAt: null,
      });
      await tx.done;
    });
  }
  /** Commit an immutable resolved snapshot. Runtime executors call this before notifying the UI. */
  async commitResolvedProfile(profile: {
    publisherNamespaceId: number;
    profileNamespaceId: number;
    account: string;
    rev: number;
    name: string;
    bio: string;
    avatarBase64: string | null;
  }): Promise<ProfileSnapshot> {
    const avatar = await decodeProfileAvatar(profile.avatarBase64);
    const snapshot: ProfileSnapshot = normalizeProfileSnapshot({
      publisherNamespaceId: profile.publisherNamespaceId,
      profileNamespaceId: profile.profileNamespaceId,
      account: profile.account,
      profileRev: profile.rev,
      name: profile.name,
      bio: profile.bio,
      avatarDigest: avatar?.digest ?? null,
    });
    const written = await this.runAccountOperation(async () => {
      const tx = (await this.db()).transaction(
        ['profiles', 'profileAvatarBlobs'],
        'readwrite',
      );
      if (avatar) await tx.objectStore('profileAvatarBlobs').put(avatar);
      const written = await this.writeSnapshot(
        tx.objectStore('profiles'),
        snapshot,
      );
      await tx.done;
      return written;
    });
    if (written)
      this.profileWake.next({
        event: 'PROFILE_AVAILABLE',
        key: {
          account: snapshot.account,
          publisherNamespaceId: snapshot.publisherNamespaceId,
          profileNamespaceId: snapshot.profileNamespaceId,
          rev: snapshot.profileRev,
        },
      });
    return snapshot;
  }
  /** Read the binary avatar selected by an immutable profile snapshot. */
  async getProfileAvatarBlob(digest: string): Promise<Blob | undefined> {
    return this.runAccountOperation(async () => {
      if (!/^[a-f0-9]{64}$/.test(digest)) return undefined;
      return (await (await this.db()).get('profileAvatarBlobs', digest))?.blob;
    });
  }
  private async writeSnapshot(
    store: {
      get(
        key: [number, number, string, number],
      ): Promise<ProfileSnapshot | undefined>;
      put(record: ProfileSnapshot): Promise<unknown>;
      transaction: {
        abort(): void;
        done: Promise<void>;
      };
    },
    record: ProfileSnapshot,
  ): Promise<boolean> {
    if (typeof record.name !== 'string' || typeof record.bio !== 'string') {
      store.transaction.abort();
      await store.transaction.done.catch(() => {});
      throw new Error('profile snapshot text is incomplete');
    }
    record = normalizeProfileSnapshot(record);
    const previous = await store.get(profileStoreKey(record));
    if (previous) {
      if (
        previous.name !== record.name ||
        previous.bio !== record.bio ||
        previous.avatarDigest !== record.avatarDigest
      ) {
        store.transaction.abort();
        await store.transaction.done.catch(() => {});
        throw new Error('conflicting cached profile revision');
      }
      return false;
    }
    await store.put(record);
    return true;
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
      const tx = (await this.db()).transaction('messages', 'readwrite');
      const message = await tx.store.get([threadId, seq]);
      if (
        !message ||
        !isCachedMessageBody(message) ||
        message.contentType !== 'SYSTEM'
      ) {
        await tx.done;
        return false;
      }
      const participant = JSON.stringify([
        publisherNamespaceId,
        profileNamespaceId,
        account,
      ]);
      if (message.localSystemProfileRevs?.[participant] === profileRev) {
        await tx.done;
        return false;
      }
      await tx.store.put({
        ...message,
        localSystemProfileRevs: {
          ...message.localSystemProfileRevs,
          [participant]: profileRev,
        },
      });
      await tx.done;
      return true;
    });
  }
  /** Filter against the current coverage before reading candidate slots. Successful
   * pages may replace either server gap state, but never rewrite local coverage. */
  private async writeMessageCandidates(
    store: Pick<
      IDBPObjectStore<
        BrowserClientSchema,
        ['messages'],
        'messages',
        'readwrite'
      >,
      'get' | 'put'
    >,
    messages: MessageQueryRow[],
    ranges: MessageRange[],
  ): Promise<void> {
    const candidates = messages.filter(
      (message) =>
        !ranges.some(
          (range) =>
            range.state === 'LOCAL_COVERED' &&
            message.seq > range.left &&
            message.seq <= range.right,
        ),
    );
    const current = await readCachedMessageBatch(store, candidates);
    const writes = new Map<string, CachedMessage>();
    for (const message of candidates) {
      const key = `${message.threadId}:${message.seq}`;
      const old = current.get(key);
      // Ordinary body insertion never replaces an existing body or tomb.
      if (old) continue;
      current.set(key, message);
      writes.set(key, message);
    }
    await Promise.all(
      [...writes.values()].map((message) => store.put(message)),
    );
  }
  async setMessageMediaStatus(
    threadId: number,
    seq: number,
    status: import('./model').MediaStatus,
  ): Promise<boolean> {
    return this.runMessageOperation(async () => {
      const tx = (await this.db()).transaction('messages', 'readwrite');
      const row = await tx.store.get([threadId, seq]);
      const changed =
        !!row && isCachedMessageBody(row) && row.mediaStatus !== status;
      if (changed && row && isCachedMessageBody(row))
        await tx.store.put({ ...row, mediaStatus: status });
      await tx.done;
      return changed;
    });
  }
  /** Reconcile against actual persisted slots, including rows skipped by coverage. */
  private async reconcileQuoteAliases(
    store: Pick<
      IDBPObjectStore<
        BrowserClientSchema,
        ['quoteEvidence'],
        'quoteEvidence',
        'readwrite'
      >,
      'get' | 'put' | 'delete'
    >,
    messages: Message[],
    slots: Map<string, CachedMessage | undefined>,
  ): Promise<void> {
    const writes: Promise<unknown>[] = [];
    for (const message of messages) {
      const row = slots.get(`${message.threadId}:${message.seq}`);
      if (!row) continue;
      if (isCachedMessageBody(row)) {
        writes.push(store.delete([row.threadId, 0, row.seq]));
        const origin = remoteAlias(row);
        if (origin)
          writes.push(
            store.get(origin).then(async (evidence) => {
              if (evidence && evidence.kind !== 'tomb')
                await store.delete(origin);
            }),
          );
      } else {
        // The tomb itself resolves local lookups, but has no byOrigin entry.
        const origin = remoteAlias(message);
        if (origin) writes.push(store.put({ kind: 'tomb' }, origin));
      }
    }
    await Promise.all(writes);
  }
  async putCachedMessages(
    messages: MessageQueryRow[],
    evidence?: QuoteEvidence,
  ): Promise<SparseCommit> {
    return this.runMessageOperation(async () => {
      if (messages.length === 0 && !evidence) return { messages: [] };
      validateMessageRows(messages);
      const userId = this.currentUserId;
      const binding = this.binding;
      const byThread = new Map<number, MessageQueryRow[]>();
      const coordinates = new Set<string>();
      for (const row of messages) {
        const key = `${row.threadId}:${row.seq}`;
        if (coordinates.has(key))
          throw new Error('duplicate cached message coordinate');
        coordinates.add(key);
        const rows = byThread.get(row.threadId) ?? [];
        rows.push(row);
        byThread.set(row.threadId, rows);
      }
      if (evidence && !byThread.has(evidence.threadId))
        byThread.set(evidence.threadId, []);
      // Acquire locks in stable order before opening the shared transaction.
      const threads = [...byThread.keys()].sort((a, b) => a - b);
      const commit = async (index: number): Promise<SparseCommit> => {
        if (index < threads.length)
          return this.withMessageThreadCommit(threads[index], () =>
            commit(index + 1),
          );
        const tx = (await this.db()).transaction(
          ['messages', 'messageRanges', 'quoteEvidence'],
          'readwrite',
        );
        try {
          const store = tx.objectStore('messages');
          const quotes = tx.objectStore('quoteEvidence');
          for (const [threadId, rows] of byThread) {
            if (!rows.length) continue;
            const ranges = await tx
              .objectStore('messageRanges')
              .getAll(
                IDBKeyRange.bound([threadId, -Infinity], [threadId, Infinity]),
              );
            await this.writeMessageCandidates(store, rows, ranges);
          }
          const slots = await readCachedMessageBatch(store, messages);
          await this.reconcileQuoteAliases(quotes, messages, slots);
          const result: SparseCommit = {
            messages: [...slots.values()].filter(
              (row): row is CachedMessageBody =>
                !!row && isCachedMessageBody(row),
            ),
          };
          if (evidence) {
            const { threadId, outcome } = evidence;
            const current = await this.resolveQuoteTarget(
              store,
              quotes,
              threadId,
              outcome.target,
            );
            if (
              !current ||
              (outcome.kind === 'missing' && current.kind !== 'missing')
            ) {
              await quotes.put(outcome, quoteKey(threadId, outcome.target));
              result.target = outcome;
            } else result.target = current;
          }
          await tx.done;
          return result;
        } catch (error) {
          try {
            tx.abort();
          } catch {
            /* Already finished. */
          }
          await tx.done.catch(() => undefined);
          throw error;
        }
      };
      const live = await commit(0);
      if (!this.isStaleBinding(binding) && userId === this.currentUserId) {
        for (const threadId of threads) {
          this.messageDbCommitted.next({ userId: Number(userId), threadId });
          this.wakeTombstoneCutoff(threadId);
        }
      }
      return live;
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
      if (afterSeq === throughSeq) return 0;
      const rows = await this.readMessageSlots(
        IDBKeyRange.bound(
          [threadId, afterSeq],
          [threadId, throughSeq],
          true,
          false,
        ),
      );
      return rows.filter(
        (message) =>
          !message.creator ||
          message.creator.account !== owner.account ||
          message.creator.namespaceId !== owner.namespaceId,
      ).length;
    });
  }
  /** Read bounded batches in one snapshot; invisible stubs never consume the page limit. */
  private async readMessageSlots(
    range: IDBKeyRange,
    orderBy: 'asc' | 'desc' = 'asc',
    take = Infinity,
  ): Promise<Message[]> {
    if (take <= 0) return [];
    const tx = (await this.db()).transaction('messages', 'readonly');
    const result: Message[] = [];
    let remaining = range;
    while (result.length < take) {
      let batch: CachedMessage[];
      if (orderBy === 'asc') {
        batch = await tx.store.getAll(remaining, 100);
      } else {
        const last = await tx.store.openKeyCursor(remaining, 'prev');
        if (!last) break;
        const first = await last.advance(99);
        const query = first
          ? IDBKeyRange.bound(
              first.primaryKey,
              remaining.upper,
              false,
              remaining.upperOpen,
            )
          : remaining;
        batch = (await tx.store.getAll(query, 100)).reverse();
      }
      for (const row of batch) {
        if (isCachedMessageBody(row)) result.push(row);
        if (result.length === take) break;
      }
      if (batch.length < 100 || result.length === take) break;
      const last = batch[batch.length - 1];
      const key = [last.threadId, last.seq];
      if (orderBy === 'asc') {
        if (indexedDB.cmp(key, range.upper) >= 0) break;
        remaining = IDBKeyRange.bound(key, range.upper, true, range.upperOpen);
      } else {
        if (indexedDB.cmp(key, range.lower) <= 0) break;
        remaining = IDBKeyRange.bound(range.lower, key, range.lowerOpen, true);
      }
    }
    await tx.done;
    return result;
  }
  private async queryCachedMessagesInternal(
    threadId: number,
    orderBy: 'desc' | 'asc',
    take: number,
    anchor?: number,
  ): Promise<Message[]> {
    const lower =
      anchor === undefined || orderBy === 'desc' ? -Infinity : anchor;
    const upper = anchor === undefined || orderBy === 'asc' ? Infinity : anchor;
    const range = IDBKeyRange.bound(
      [threadId, lower],
      [threadId, upper],
      orderBy === 'asc' && anchor !== undefined,
      orderBy === 'desc' && anchor !== undefined,
    );
    return this.readMessageSlots(range, orderBy, take);
  }
  async getMessageRanges(threadId: number): Promise<MessageRange[]> {
    return this.runMessageOperation(() =>
      this.getMessageRangesInternal(threadId),
    );
  }
  async getMessageEndSeq(threadId: number): Promise<number | undefined> {
    return this.runMessageOperation(async () => {
      const tx = (await this.db()).transaction(['threads', 'threadResourceSync']);
      const [thread, target] = await Promise.all([
        tx.objectStore('threads').getKey(threadId),
        tx.objectStore('threadResourceSync').get(threadId),
      ]);
      if (thread === undefined) throw new Error('missing thread for message target');
      return readMessageEndSeq(target?.messageEndSeq);
    });
  }
  private async getMessageRangesInternal(
    threadId: number,
  ): Promise<MessageRange[]> {
    return (await this.db()).getAll(
      'messageRanges',
      IDBKeyRange.bound([threadId, -Infinity], [threadId, Infinity]),
    );
  }
  async commitMessagePage(
    input: CommitMessagePageInput,
    lifetime?: AbortSignal,
  ): Promise<CommittedMessagePage> {
    return this.runMessageOperation(
      () =>
        this.withMessageThreadCommit(
          input.threadId,
          () => this.commitMessagePageInternal(input),
          lifetime,
        ),
      lifetime,
    );
  }
  private async commitMessagePageInternal(
    input: CommitMessagePageInput,
  ): Promise<CommittedMessagePage> {
    const userId = this.currentUserId;
    const binding = this.binding;
    if (input.messages.some((message) => message.threadId !== input.threadId))
      throw new Error('message page contains a message from another thread');
    if (
      input.messageEndSeq !== undefined &&
      (!Number.isSafeInteger(input.messageEndSeq) || input.messageEndSeq < 0)
    )
      throw new Error('known newest message sequence is invalid');
    validateMessageRows(input.messages);
    // Validate the untouched response, even when every row will be filtered out.
    validateMessageResponse(
      input.scan,
      input.gaps,
      input.messages.map((message) => message.seq),
    );
    const tx = (await this.db()).transaction(
      ['messages', 'messageRanges', 'threads', 'quoteEvidence', 'threadResourceSync'],
      'readwrite',
    );
    let ranges: MessageRange[];
    let committedMessages: Message[];
    try {
      const rangeKey = IDBKeyRange.bound(
        [input.threadId, -Infinity],
        [input.threadId, Infinity],
      );
      const rangeStore = tx.objectStore('messageRanges');
      const current = await rangeStore.getAll(rangeKey);
      await this.writeMessageCandidates(
        tx.objectStore('messages'),
        input.messages,
        current,
      );
      ranges = reduceMessageRanges({
        threadId: input.threadId,
        current,
        scan: input.scan,
        gaps: input.gaps,
        messageSeqs: input.messages.map((message) => message.seq),
      });
      if (input.messageEndSeq !== undefined) {
        const id = input.threadId;
        if (await tx.objectStore('threads').getKey(id) === undefined)
          throw new Error('missing thread for message target');
        const targets = tx.objectStore('threadResourceSync');
        await targets.put(advanceThreadResourceTargets(
          await targets.get(id), id, { messageEndSeq: input.messageEndSeq },
        ));
      }
      await rangeStore.delete(rangeKey);
      await Promise.all(ranges.map((range) => rangeStore.put(range)));
      // Return persisted input slots, including stored rows skipped by the coverage filter.
      const slots = await readCachedMessageBatch(
        tx.objectStore('messages'),
        input.messages,
      );
      await this.reconcileQuoteAliases(
        tx.objectStore('quoteEvidence'),
        input.messages,
        slots,
      );
      committedMessages = [...slots.values()].filter(
        (row): row is CachedMessageBody => !!row && isCachedMessageBody(row),
      );
      await tx.done;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        /* Already finished. */
      }
      await tx.done.catch(() => undefined);
      throw error;
    }
    if (!this.isStaleBinding(binding) && userId === this.currentUserId) {
      this.messageDbCommitted.next({
        userId: Number(userId),
        threadId: input.threadId,
      });
      this.wakeTombstoneCutoff(input.threadId);
    }
    return { messages: committedMessages, ranges };
  }
  async getMessage(
    threadId: number,
    seq: number,
  ): Promise<Message | undefined> {
    return this.runMessageOperation(() =>
      this.getMessageInternal(threadId, seq),
    );
  }
  async readQuoteTarget(
    threadId: number,
    anchor: HistoryAnchor,
  ): Promise<QuoteTarget> {
    return this.runMessageOperation<QuoteTarget>(async () => {
      const tx = (await this.db()).transaction(['messages', 'quoteEvidence']);
      const target = await this.resolveQuoteTarget(
        tx.objectStore('messages'),
        tx.objectStore('quoteEvidence'),
        threadId,
        anchor,
      );
      await tx.done;
      return target;
    });
  }
  private async resolveQuoteTarget(
    messages: {
      get(key: [number, number]): Promise<CachedMessage | undefined>;
      index(name: 'byOrigin'): {
        get(key: QuoteKey): Promise<CachedMessage | undefined>;
      };
    },
    quotes: Pick<
      IDBPObjectStore<
        BrowserClientSchema,
        ['quoteEvidence'],
        'quoteEvidence',
        'readonly'
      >,
      'get'
    >,
    threadId: number,
    anchor: HistoryAnchor,
  ): Promise<QuoteTarget> {
    const key = quoteKey(threadId, anchor);
    const evidence = await quotes.get(key);
    if (evidence?.kind === 'tomb' || evidence?.kind === 'missing')
      return { kind: 'missing', target: anchor };
    const row =
      key[1] === 0
        ? await messages.get([threadId, key[2]])
        : await messages.index('byOrigin').get(key);
    if (!row) return evidence;
    if (!isCachedMessageBody(row)) return { kind: 'missing', target: anchor };
    // Visibility denial applies to either selector for the same cached body.
    const alias: QuoteKey | undefined =
      key[1] === 0 ? remoteAlias(row) : [threadId, 0, row.seq];
    const other = alias && (await quotes.get(alias));
    if (other?.kind === 'missing' || other?.kind === 'tomb')
      return { kind: 'missing', target: anchor };
    return { kind: 'message', message: row };
  }
  async getTombstoneCutoff(threadId: number): Promise<number> {
    return this.runMessageOperation(async () => {
      const tx = (await this.db()).transaction(
        ['messages', 'messageRanges'],
        'readonly',
      );
      const key = IDBKeyRange.bound(
        [threadId, -Infinity],
        [threadId, Infinity],
      );
      const last = await tx.objectStore('messages').openKeyCursor(key, 'prev');
      const ranges = await tx.objectStore('messageRanges').getAll(key);
      const cutoff = ranges.reduce(
        (max, range) => Math.max(max, range.right),
        last?.primaryKey[1] ?? 0,
      );
      await tx.done;
      return cutoff;
    });
  }
  async getDeletedHwm(threadId: number): Promise<number> {
    return this.runMessageOperation(async () => {
      const tx = (await this.db()).transaction('threads', 'readonly');
      const record = await tx.store.get(threadId);
      const hwm = readDeletedHwm(record?.deletedHwm);
      await tx.done;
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
      await this.withMessageThreadCommit(threadId, async () => {
        const tx = (await this.db()).transaction(
          ['threads', 'messages', 'quoteEvidence'],
          'readwrite',
        );
        try {
          const thread = await tx.objectStore('threads').get(threadId);
          const currentHwm = readDeletedHwm(thread?.deletedHwm);
          if (!thread)
            throw new Error('missing thread for deleted-message HWM');
          const messageStore = tx.objectStore('messages');
          // Observe each request before issuing the next one: a synchronous put
          // failure must not strand pending promises when the transaction aborts.
          for (const item of items) {
            // Preserve the remote alias without loading private message content.
            const cursor = await messageStore
              .index('byLocalOrigin')
              .openKeyCursor(
                IDBKeyRange.bound(
                  [threadId, item.messageSeq, 1],
                  [threadId, item.messageSeq, Infinity],
                ),
              );
            const quotes = tx.objectStore('quoteEvidence');
            if (cursor) {
              const [, , namespaceId, originSeq] = cursor.key;
              await quotes.put({ kind: 'tomb' }, [
                threadId,
                namespaceId,
                originSeq,
              ]);
            }
            await quotes.delete([threadId, 0, item.messageSeq]);
            await messageStore.put({
              threadId,
              seq: item.messageSeq,
              contentType: 'TOMB',
              isDeleted: true,
              deletionType: item.type,
            });
          }
          await tx.objectStore('threads').put({
            ...thread,
            deletedHwm: Math.max(currentHwm, hwm),
          });
          await tx.done;
        } catch (error) {
          try {
            tx.abort();
          } catch {
            /* Already finished. */
          }
          await tx.done.catch(() => undefined);
          throw error;
        }
      });
    });
  }
  private async getMessageInternal(
    threadId: number,
    seq: number,
  ): Promise<Message | undefined> {
    const value = await (await this.db()).get('messages', [threadId, seq]);
    if (!value) return undefined;
    return isCachedMessageBody(value) ? value : undefined;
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
    const messages = await Promise.all(
      threadIds.map(async (threadId) => {
        let anchor: number | undefined;
        for (;;) {
          const rows = await this.queryCachedMessagesInternal(
            threadId,
            'desc',
            100,
            anchor,
          );
          const body = rows.find(isCachedMessageBody);
          if (body) return body;
          if (rows.length < 100) return undefined;
          anchor = rows[rows.length - 1].seq;
        }
      }),
    );
    return messages.filter(
      (message): message is Message => message !== undefined,
    );
  }
  async deleteMessagesByThread(threadId: number): Promise<void> {
    return this.runMessageOperation(() =>
      this.withMessageThreadCommit(threadId, () =>
        this.deleteMessagesByThreadInternal(threadId),
      ),
    );
  }
  private async deleteMessagesByThreadInternal(
    threadId: number,
  ): Promise<void> {
    const tx = (await this.db()).transaction(
      ['messages', 'messageRanges', 'quoteEvidence'],
      'readwrite',
    );
    await this.evictMessageBodies(
      tx.objectStore('messages'),
      IDBKeyRange.bound([threadId, -Infinity], [threadId, Infinity]),
    );
    await this.evictQuoteEvidence(
      tx.objectStore('quoteEvidence'),
      IDBKeyRange.bound([threadId, -Infinity], [threadId, Infinity]),
    );
    await tx
      .objectStore('messageRanges')
      .delete(IDBKeyRange.bound([threadId, -Infinity], [threadId, Infinity]));
    await tx.done;
  }
  private async evictQuoteEvidence(
    store: IDBPObjectStore<
      BrowserClientSchema,
      ['messages', 'messageRanges', 'quoteEvidence'],
      'quoteEvidence',
      'readwrite'
    >,
    range?: IDBKeyRange,
  ): Promise<void> {
    let cursor = await store.openCursor(range);
    while (cursor) {
      if (cursor.value.kind !== 'tomb') await cursor.delete();
      cursor = await cursor.continue();
    }
  }
  private async evictMessageBodies(
    store: IDBPObjectStore<
      BrowserClientSchema,
      ['messages', 'messageRanges', 'quoteEvidence'],
      'messages',
      'readwrite'
    >,
    range?: IDBKeyRange,
  ): Promise<void> {
    let cursor = await store.openCursor(range);
    while (cursor) {
      if (isCachedMessageBody(cursor.value)) await cursor.delete();
      cursor = await cursor.continue();
    }
  }
  /** Request persistent storage so the browser doesn't evict the origin under disk pressure. */
  private async requestPersistence(): Promise<void> {
    if (this.persistedRequested) return;
    this.persistedRequested = true;
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      try {
        await navigator.storage.persist();
      } catch {
        /* non-critical */
      }
    }
  }
}
