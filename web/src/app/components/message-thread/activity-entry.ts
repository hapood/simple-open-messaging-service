import type { ThreadAuthor } from '../../../../../shared/thread-author';
import type { LatestMessageNotification } from './chatbox-change.contract';
import type { SendActivityChange, SendActivitySelfPresentation } from '../../lib/chat-box/send-activity';
import type { AvatarProfileRef } from '../../services/avatar-profile-ref';
import type { AvatarDomainSource } from '../user-avatar/model';
import type { MessageInput } from '../message-cards/message-input';

export interface ActivityPeer {
  readonly key: string;
  readonly author: ThreadAuthor;
  readonly profile: AvatarProfileRef | undefined;
  readonly domainSource: AvatarDomainSource;
}

/** Finite descending interval captured before requesting, never a moving head. */
export interface ActivityRequest {
  readonly renderId: string;
  readonly requestId: string;
  readonly start: number;
  readonly end: number;
  readonly facts: readonly LatestMessageNotification[];
}

export interface ActivityResult {
  readonly kind: 'activity-result';
  readonly request: ActivityRequest;
  readonly items: readonly MessageInput[];
  /** Successfully scanned (coveredAfter, start], including deleted/system items. */
  readonly coveredAfter: number;
  readonly hasMore: boolean;
}

export interface ActivityFacts {
  readonly kind: 'activity-facts';
  readonly facts: readonly SendActivityChange[];
  readonly results: readonly ActivityResult[];
}

/** Applied activity facts return to PendingChanges when paging replaces the tail. */
export interface ActivityState {
  readonly pending: readonly LatestMessageNotification[];
  readonly sending: ReadonlyMap<string, Exclude<SendActivityChange, { kind: 'self-presentation' | 'settled' }>>;
  readonly self: SendActivitySelfPresentation;
}

/** Applied data, including lossless facts; avatar deduplication is presentation only. */
export interface ActivityEntry extends ActivityState {
  readonly kind: 'activity';
  readonly renderId: string;
  /** Finite descending input for the mounted component; not a host request. */
  readonly start: number;
  readonly end: number;
  readonly facts: readonly LatestMessageNotification[];
  readonly view: {
    readonly mode: 'direct' | 'group';
    readonly primary: ActivityPeer | undefined;
    readonly trailing: readonly ActivityPeer[];
    readonly overflow: boolean;
    readonly peerVisible: boolean;
    readonly selfVisible: boolean;
    readonly selfContinuation: boolean;
    readonly peerContinuation: boolean;
    readonly hasPrevious: boolean;
    readonly showSelfAvatar: boolean;
  };
}
