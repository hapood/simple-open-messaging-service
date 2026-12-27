import type { Observable } from 'rxjs';
import type {
  ProfileKey,
  ProfileDemand,
} from '../../../../shared/profile-demand';
import type { MessageQueryRow, Message } from './model';
import type {
  MessageInterval,
  MessageRange,
  ServerMessageRange,
} from './message-range';
import type { MessagePreviewPresentation } from '../../../../shared/message-preview';
export interface ProfileSnapshot {
  publisherNamespaceId: number;
  profileNamespaceId: number;
  account: string;
  profileRev: number;
  name: string;
  avatarDigest: string | null;
  bio: string;
}

export type ProfileResolutionAttempt =
  | { status: 'READY'; profile: ProfileSnapshot }
  | { status: 'PENDING'; key: ProfileKey };

export type ProfileWake =
  | { event: 'PROFILE_AVAILABLE'; key: ProfileKey; demand?: ProfileDemand }
  | {
      event: 'PROFILE_UNAVAILABLE';
      key: ProfileKey;
      reason: string;
    };

export interface AccountInvalidationSource {
  readonly invalidated$: Observable<unknown>;
}

export interface ProfileNamespaceBinding {
  publisherNamespaceId: number;
  profileNamespaceId: number;
  domain: string | null;
  rootPublicKey: string | null;
  updateFeedId: number;
  changeSeq: number;
  expired: boolean;
  status: 'ACTIVE' | 'ARCHIVED';
  refreshedAt: number;
}

export interface ProfileNamespacePairKey {
  publisherNamespaceId: number;
  profileNamespaceId: number;
}

export interface ProfileNamespaceTomb {
  publisherNamespaceId: number;
  profileNamespaceId: number;
  createdAt: number;
}

export interface ProfileTomb {
  publisherNamespaceId: number;
  profileNamespaceId: number;
  account: string;
  createdAt: number;
}

export interface CommitMessagePageInput {
  threadId: number;
  scan: MessageInterval | null;
  messages: MessageQueryRow[];
  gaps: ServerMessageRange[];
  messageEndSeq?: number;
}

export interface CommittedMessagePage {
  /** Persisted live rows for the input message sequences, excluding deletion stubs. */
  messages: Message[];
  ranges: MessageRange[];
}

export class AccountCacheEndedError extends Error {
  constructor(options?: ErrorOptions) {
    super('account cache binding ended', options);
    this.name = 'AccountCacheEndedError';
  }
}

export class ClientCacheBinding {
  private readonly controller = new AbortController();
  readonly signal: AbortSignal = this.controller.signal;
  constructor(readonly admitted: boolean) {}
  get ended(): boolean {
    return this.signal.aborted;
  }
  retire(): void {
    this.controller.abort();
  }
}

export class LocalCacheUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LocalCacheUnavailableError';
  }
}

export class LocalCacheCorruptionError extends LocalCacheUnavailableError {
  readonly localCacheCorruption = true;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LocalCacheCorruptionError';
  }
}

export class LocalCacheVersionMismatchError extends LocalCacheCorruptionError {
  constructor(name: string) {
    super(`local cache schema version mismatch: ${name}`);
    this.name = 'LocalCacheVersionMismatchError';
  }
}

export interface ThreadAttentionProjection {
  threadId: number;
  lastReadSeq: number;
  unreadCount: number;
  /** Coordinate of this exact displayed preview, not the resource head. */
  lastMessageSeq: number | null;
  lastMessageStatus: 'LIVE' | 'USER_RETRACTION' | 'MODERATION_REMOVAL' | null;
  lastMessagePreview: MessagePreviewPresentation | null;
  lastMessageAt: number | null;
  lastMessageSenderAccount: string | null;
  lastMessageSenderNamespaceId: number | null;
  lastMessageSenderProfileRev: number | null;
}
