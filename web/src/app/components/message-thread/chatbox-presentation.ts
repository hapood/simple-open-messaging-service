import type {
  AppliedEntry,
  ListEntry,
  MessageEntry,
  AlbumEntry,
  DateEntry,
  UnreadEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import type { ActivityEntry, ActivityPeer } from './activity-entry';
import { sameDay } from '../message-cards/date-format';
import { homeIdentity } from '../user-avatar/model';
import {
  firstMessage,
  lastMessage,
  compactNeighbours,
} from '../message-cards/transform-chat-entries';

import { uuid } from '../../lib/uuid';

type MediaEntry = MessageEntry | AlbumEntry;

export function applied(row: ListEntry, groupId = row.renderId): AppliedEntry {
  return 'groupId' in row && row.groupId === groupId
    ? row as AppliedEntry
    : { ...row, groupId };
}

export function existingGroup(row: ListEntry): string | undefined {
  return 'groupId' in row && typeof row.groupId === 'string' ? row.groupId : undefined;
}

/** First surviving member owns a merged group. A split can claim its old ID only once. */
export function groupWriter(output: AppliedEntry[]) {
  const claimed = new Set<string>();
  let start = 0;
  let id: string | undefined;
  let provisional = false;
  return (row: ListEntry) => {
    if (row.kind !== 'message' && row.kind !== 'album') {
      output.push(applied(row));
      return;
    }
    const prior = existingGroup(row);
    if (row.view.isGroupStart || !id) {
      start = output.length;
      provisional = !prior || claimed.has(prior);
      id = prior && !claimed.has(prior) ? prior : uuid();
      claimed.add(id);
    } else if (provisional && prior && !claimed.has(prior)) {
      // Only the newly prepended prefix needs repair, never the retained suffix.
      provisional = false;
      id = prior;
      claimed.add(id);
      for (let i = start; i < output.length; i++) output[i] = applied(output[i], id);
    }
    output.push(applied(row, id));
  };
}

export interface PresentationContext {
  readonly account: string | undefined;
  readonly group: boolean;
  readonly profile: ActivityPeer['profile'];
  readonly selections: MessageEntry['selections'];
  readonly unread: number | null;
  readonly showSelf: boolean;
}

// UUIDv8: encode the local midnight or read boundary directly, with distinct
// variants of the payload for dates and unread. No dependency on mounted rows.
function separatorId(value: number, unread: boolean, occurrence = 0): string {
  const key = BigInt.asUintN(64, BigInt(value)).toString(16).padStart(16, '0');
  const ordinal = occurrence.toString(16).padStart(8, '0');
  return `${key.slice(0, 8)}-${key.slice(8, 12)}-8000-800${unread ? 1 : 0}-${key.slice(12)}${ordinal}`;
}

export function separators(
  current: MediaEntry,
  previous: ReturnType<typeof lastMessage>,
  unread: number | null,
  oldDate?: DateEntry,
  oldUnread?: UnreadEntry,
  occurrences?: Map<number, number>,
) {
  const first = firstMessage(current)!;
  let date: DateEntry | undefined;
  if (!previous || !sameDay(previous.createdAt, first.createdAt)) {
    const day = new Date(first.createdAt).setHours(0, 0, 0, 0);
    const occurrence = occurrences?.get(day) ?? 0;
    occurrences?.set(day, occurrence + 1);
    date = oldDate ?? {
      kind: 'date',
      renderId: separatorId(day, false, occurrence),
      timestamp: first.createdAt,
    };
  }
  const divider =
    unread !== null &&
    first.seq > unread &&
    (!previous || previous.seq <= unread)
      ? (oldUnread ?? { kind: 'unread' as const, renderId: separatorId(unread, true) })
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
  // Activity simulates continuation on its own two sides, never extending a
  // sender's sticky range or taking the last real message's avatar.
  const tail = !compactNeighbours(lastMessage(current), firstMessage(lookahead), unread);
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
      identity: homeIdentity(author.namespaceId),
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
