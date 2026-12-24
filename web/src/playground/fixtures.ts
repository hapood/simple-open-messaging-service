import { signal } from '@angular/core';
import { createP2PConversation, type Message } from '../app/services/model';
import {
  parseSourceMessage,
  type SourceMessage,
} from '../app/components/message-thread/source-message';
import type { MessageEntry } from '../app/lib/chat-box/chatbox-entry.contract';
import {
  serializeAudienceMention,
  serializeUserMention,
} from '../app/lib/message-entity';

export function fixtureMessage(
  seq: number,
  account: string,
  contentType: Message['contentType'],
  content: object,
  createdAt = 1735727040000,
  threadId = 1,
): Message {
  return {
    seq,
    originSeq: seq,
    threadId,
    namespaceId: 0,
    publisherNamespaceId: 0,
    profileNamespaceId: 0,
    profileRev: 1,
    creator: { account, namespaceId: 0 },
    createdAt,
    updatedAt: createdAt,
    isDeleted: false,
    localState: 'READY',
    contentType,
    content: JSON.stringify(content),
  };
}

export function messageEntry(
  source: SourceMessage,
  isSelf: boolean,
): MessageEntry {
  return {
    kind: 'message',
    renderId: `preview-${source.threadId}-${source.seq}`,
    message: source,
    selections: signal<ReadonlySet<number>>(new Set()),
    view: {
      isSelf,
      isShowHead: true,
      hasAvatarColumn: true,
      isGroupStart: true,
      groupPosition: 'single',
    },
  };
}

export function message(
  seq: number,
  isSelf = false,
  mentionState?: 'me' | 'all' | 'other' | 'none',
): MessageEntry {
  const mention =
    mentionState === 'all'
      ? serializeAudienceMention('everyone', 'all')
      : mentionState === 'me'
        ? serializeUserMention('you', 0, 'you')
        : mentionState === 'other'
          ? serializeUserMention('Sam', 0, 'Sam')
          : null;
  const text = mention
    ? `${mention} Please check this message.`
    : `Message ${seq} — ${seq % 4 === 0 ? 'A longer message to inspect wrapping and stable scroll position. '.repeat(3) : 'A small moment, rendered by the real message component.'}`;
  return messageEntry(
    parseSourceMessage(
      fixtureMessage(seq, isSelf ? 'you' : 'alex', 'PURE_TEXT', { text }),
    ),
    isSelf,
  );
}

export const thread = createP2PConversation({
  threadId: 1,
  publisherNamespaceId: 0,
  account: 'alex',
  profileRev: 0,
  profile: { name: 'Alex', bio: '', avatarDigest: null },
});
