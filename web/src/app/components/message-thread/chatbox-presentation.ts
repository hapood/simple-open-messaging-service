import type {
  ListEntry,
  MessageEntry,
  AlbumEntry,
  DateEntry,
  UnreadEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import type { ActivityEntry, ActivityPeer } from './activity-entry';
import { uuid } from '../../lib/uuid';
import { sameDay } from '../message-cards/date-format';
import {
  firstMessage,
  lastMessage,
  compactNeighbours,
} from '../message-cards/transform-chat-entries';

type MediaEntry = MessageEntry | AlbumEntry;
export interface PresentationContext {
  readonly account: string | undefined;
  readonly group: boolean;
  readonly profile: ActivityPeer['profile'];
  readonly selections: MessageEntry['selections'];
  readonly unread: number | null;
  readonly showSelf: boolean;
}

export function separators(
  current: MediaEntry,
  previous: ReturnType<typeof lastMessage>,
  unread: number | null,
  oldDate?: DateEntry,
  oldUnread?: UnreadEntry,
) {
  const first = firstMessage(current)!;
  const date =
    !previous || !sameDay(previous.createdAt, first.createdAt)
      ? (oldDate ?? {
          kind: 'date' as const,
          renderId: uuid(),
          timestamp: first.createdAt,
        })
      : undefined;
  const divider =
    unread !== null &&
    first.seq >= unread &&
    (!previous || previous.seq < unread)
      ? (oldUnread ?? { kind: 'unread' as const, renderId: uuid() })
      : undefined;
  return { date, divider };
}

export function presentMedia(
  previous: ListEntry | undefined,
  current: MediaEntry,
  lookahead: ListEntry | undefined,
  divider: boolean,
  context: PresentationContext,
): MediaEntry {
  const first = firstMessage(current)!;
  const { unread, showSelf } = context;
  const head =
    divider || !compactNeighbours(lastMessage(previous), first, unread);
  const activityContinuation =
    lookahead?.kind === 'activity' &&
    (lookahead.pending.some(
      (fact) =>
        fact.author.account === first.creator.account &&
        fact.author.namespaceId === first.creator.namespaceId,
    ) ||
      (lookahead.self.visible &&
        first.creator.namespaceId === 0 &&
        first.creator.account === context.account));
  const tail =
    !activityContinuation &&
    !compactNeighbours(lastMessage(current), firstMessage(lookahead), unread);
  const self =
    first.creator.namespaceId === 0 &&
    first.creator.account === context.account;

  const view: MediaEntry['view'] = {
    isSelf: self,
    isShowHead: (context.group ? tail : head) && (!self || showSelf),
    hasAvatarColumn: !self || showSelf,
    isGroupStart: head,
    groupPosition: head ? (tail ? 'single' : 'head') : tail ? 'tail' : 'body',
  };
  const selections = context.selections;
  if (
    current.selections !== selections ||
    current.view.isSelf !== view.isSelf ||
    current.view.isShowHead !== view.isShowHead ||
    current.view.hasAvatarColumn !== view.hasAvatarColumn ||
    current.view.isGroupStart !== view.isGroupStart ||
    current.view.groupPosition !== view.groupPosition
  )
    current = { ...current, selections, view };

  return current;
}

export function presentActivity(
  previous: ListEntry | undefined,
  current: ActivityEntry,
  context: PresentationContext,
): ActivityEntry {
  const { account, showSelf } = context;
  const peers = new Map<string, ActivityPeer>();
  let own = current.self.visible || current.sending.size > 0;
  for (const fact of current.pending) {
    const author = fact.author;
    if (author.namespaceId === 0 && author.account === account) {
      own = true;
      continue;
    }
    const key = JSON.stringify([author.namespaceId, author.account]);
    peers.set(key, {
      key,
      author,
      profile: context.profile,
      domainSource: { type: 'namespace', namespaceId: author.namespaceId },
    });
  }
  const values = [...peers.values()];
  const previousAuthor = lastMessage(previous)?.creator;
  const primary = values[0];
  return {
    ...current,
    view: {
      mode: context.group ? 'group' : 'direct',
      primary,
      trailing: values.slice(1, 3),
      overflow: values.length > 3,
      peerVisible: values.length > 0,
      selfVisible: own,
      selfContinuation:
        previousAuthor?.namespaceId === 0 && previousAuthor.account === account,
      peerContinuation:
        !!previousAuthor &&
        !!primary &&
        previousAuthor.namespaceId === primary.author.namespaceId &&
        previousAuthor.account === primary.author.account,
      hasPrevious: !!previous,
      showSelfAvatar: showSelf,
    },
  };
}
