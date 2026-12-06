import type {
  ChatItemData,
  TextMessageItem,
} from '../app/components/message-cards/chat-item';
import { playgroundAvatars } from './playground-avatars';
import { createP2PConversation } from '../app/services/model';

/** The same local profile directory feeds list, header and pending-author avatars. */
export const showcasePeers = [
  'Maya',
  'Noah',
  'Liam',
  'Ivy',
  'Jordan',
  'Robin',
].map((account, index) =>
  createP2PConversation({
    threadId: 100 + index,
    publisherNamespaceId: 0,
    account,
    profileRev: playgroundAvatars[account.toLowerCase()] ? 1 : 0,
    profile: {
      name: account,
      bio: '',
      avatarDigest: playgroundAvatars[account.toLowerCase()]
        ? `playground:${account.toLowerCase()}`
        : null,
    },
  }),
);

export function showcaseMessage(
  id: number,
  sender: string,
  text: string,
  time: string,
  group = false,
): TextMessageItem {
  return {
    type: 'msg',
    contentType: 'PURE_TEXT',
    msgId: id,
    creator: sender,
    isSelf: sender === 'Alice',
    name: sender,
    sender: {
      kind: 'snapshot',
      name: sender,
      account: sender,
      imageUrl: playgroundAvatars[sender.toLowerCase()] ?? null,
      domainSource: { type: 'namespace', namespaceId: 0 },
    },
    senderDisplayContext: group ? 'group' : 'direct',
    text,
    time,
    createdAtMs: 1735727040000 + id * 1000,
    images: null,
    file: null,
  };
}

export const directShowcaseMessages: readonly ChatItemData[] = [
  {
    type: 'system',
    contentType: 'SYSTEM',
    msgId: 1,
    isSelf: false,
    name: 'System',
    text: JSON.stringify({
      type: 'FRIEND_ADDED',
      participants: [
        {
          account: 'Maya',
          publisherNamespaceId: 0,
          profileNamespaceId: 0,
          profileRev: 1,
        },
        {
          account: 'Alice',
          publisherNamespaceId: 0,
          profileNamespaceId: 0,
          profileRev: 1,
        },
      ],
    }),
    time: '10:20',
    createdAtMs: 1735726920000,
    images: null,
    file: null,
  },
  showcaseMessage(
    2,
    'Maya',
    'Are we still shipping the new scroll kernel tonight?',
    '10:22',
  ),
];

export const groupShowcaseReplies: readonly TextMessageItem[] = [
  showcaseMessage(11, 'Noah', 'Zero drops on EU node.', '10:25', true),
  showcaseMessage(
    12,
    'Liam',
    'Scroll anchor stayed rock solid.',
    '10:25',
    true,
  ),
  showcaseMessage(13, 'Ivy', 'Android wake-up sync took 180ms.', '10:26', true),
  showcaseMessage(14, 'Jordan', 'Looks ready to tag v1!', '10:26', true),
];

export const groupShowcaseMessages: readonly TextMessageItem[] = [
  showcaseMessage(
    4,
    'Noah',
    'Morning team, federation v1 smoke test is starting.',
    '10:12',
    true,
  ),
  showcaseMessage(5, 'Liam', 'EU and US nodes are both synced.', '10:14', true),
  showcaseMessage(
    6,
    'Ivy',
    'Android client cold-start memory is down to 34MB.',
    '10:16',
    true,
  ),
  showcaseMessage(
    7,
    'Jordan',
    'Nice! Checking the virtual scroll anchor under load.',
    '10:19',
    true,
  ),
  showcaseMessage(
    8,
    'Noah',
    'Push wake-up latency looks clean too.',
    '10:21',
    true,
  ),
  showcaseMessage(
    9,
    'Liam',
    'Just deployed the latest build to staging.',
    '10:23',
    true,
  ),
  showcaseMessage(
    10,
    'Alice',
    'Staging is live — anyone seeing latency spikes?',
    '10:25',
    true,
  ),
];
