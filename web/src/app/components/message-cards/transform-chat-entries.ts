import type { SourceMessage as Message } from '../message-thread/source-message';
import type { ListEntry } from '../../lib/chat-box/chatbox-entry.contract';
import { sameDay } from './date-format';

export const ALBUM_MAX = 6;

export function firstMessage(
  entry: ListEntry | null | undefined,
): Message | undefined {
  return entry?.kind === 'message'
    ? entry.message
    : entry?.kind === 'album'
      ? entry.messages[0]
      : undefined;
}

export function lastMessage(
  entry: ListEntry | null | undefined,
): Message | undefined {
  return entry?.kind === 'album' ? entry.messages.at(-1) : firstMessage(entry);
}

export function entryBoundary(
  entry: ListEntry | undefined,
  older: boolean,
): number | undefined {
  if (entry?.kind === 'gap') return older ? entry.data.left : entry.data.right;
  return (older ? firstMessage(entry) : lastMessage(entry))?.seq;
}

export function sameAuthor(a: Message, b: Message): boolean {
  return (
    a.creator.account === b.creator.account &&
    a.creator.namespaceId === b.creator.namespaceId
  );
}

/** A missing/deleted exact unread seq still divides the surrounding messages. */
export function crossesUnread(
  a: Message,
  b: Message,
  unread: number | null,
): boolean {
  return unread !== null && a.seq < unread && b.seq >= unread;
}

export function compactNeighbours(
  a: Message | undefined,
  b: Message | undefined,
  unread: number | null,
): boolean {
  return (
    !!a &&
    !!b &&
    a.contentType === 'PURE_TEXT' &&
    b.contentType === 'PURE_TEXT' &&
    sameAuthor(a, b) &&
    sameDay(a.createdAt, b.createdAt) &&
    !crossesUnread(a, b, unread)
  );
}

export function albumNeighbours(
  a: Message,
  b: Message,
  unread: number | null,
): boolean {
  // A quoted attachment owns its own preview and cannot be folded into an album.
  return (
    ['IMAGE', 'VIDEO'].includes(a.contentType) &&
    ['IMAGE', 'VIDEO'].includes(b.contentType) &&
    !a.quoteTarget &&
    !b.quoteTarget &&
    sameAuthor(a, b) &&
    sameDay(a.createdAt, b.createdAt) &&
    !crossesUnread(a, b, unread)
  );
}
