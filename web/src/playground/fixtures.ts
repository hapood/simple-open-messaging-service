import type { TextMessageItem } from '../app/components/message-cards/chat-item';
import type { ConversationItem } from '../app/services/model';

export function message(
  id: number,
  self = false,
  mention?: 'me' | 'all' | 'other',
): TextMessageItem {
  return {
    type: 'msg',
    contentType: 'PURE_TEXT',
    msgId: id,
    creator: self ? 'you' : 'alex',
    isSelf: self,
    name: self ? 'You' : 'Alex',
    senderDisplayContext: 'group',
    text: `Message ${id} — ${id % 4 === 0 ? 'A longer message to inspect wrapping and stable scroll position. '.repeat(3) : 'A small moment, rendered by the real message component.'}`,
    time: '10:24',
    createdAtMs: 1735727040000,
    images: null,
    file: null,
    ...(mention
      ? {
          mentionState: mention === 'other' ? ('none' as const) : mention,
          textSegments: [
            {
              kind: 'mention' as const,
              target: mention,
              text:
                mention === 'all'
                  ? '@everyone'
                  : mention === 'me'
                    ? '@you'
                    : '@Sam',
            },
            { kind: 'text' as const, text: ' Please check this message.' },
          ],
        }
      : {}),
  };
}

export const thread: ConversationItem = {
  type: 'P2P',
  threadId: 1,
  publisherNamespaceId: 0,
  account: 'alex',
  profileRev: 0,
  profile: { name: 'Alex', bio: '', avatarDigest: null },
  selfMentionNamespaceId: null,
  role: null,
  lastMessageAt: null,
  messageEndSeq: 0,
  groupMetaFeedEndId: null,
  muted: false,
  pinned: false,
  pinnedAt: null,
  unreadCount: 0,
  mentionUnread: [],
};
