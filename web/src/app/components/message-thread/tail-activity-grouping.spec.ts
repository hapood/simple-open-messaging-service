import { describe, expect, it } from 'vitest';
import type { ThreadAuthor } from '../../../../../shared/thread-author';
import { messageCreatorKey } from '../../services/model';
import type {
  AuthoredMessageContent,
  ChatItemData,
  TextMessageItem,
} from '../message-cards/chat-item';
import { tailActivityGrouping } from './tail-activity-grouping';

const PEER: ThreadAuthor = { account: 'alice', namespaceId: 2 };

function textMessage(overrides: Partial<TextMessageItem> = {}): TextMessageItem {
  return {
    type: 'msg',
    msgId: 10,
    creator: messageCreatorKey(PEER),
    isSelf: false,
    name: 'Alice',
    text: 'Hello',
    time: '12:00',
    createdAtMs: 0,
    contentType: 'PURE_TEXT',
    images: null,
    file: null,
    ...overrides,
  };
}

const noContinuation = {
  hasPreviousMessage: true,
  selfContinuation: false,
  peerContinuation: false,
};

const nonTextContent: AuthoredMessageContent[] = [
  { contentType: 'IMAGE', images: [], file: null },
  { contentType: 'VIDEO', images: [], file: null },
  { contentType: 'AUDIO', images: [], file: null },
  { contentType: 'GALLERY', images: [], file: null },
  {
    contentType: 'FILE',
    images: null,
    file: { url: '/file', name: 'file', size: 1, mimeType: 'text/plain' },
  },
  { contentType: 'LINK', images: null, file: null },
  { contentType: 'CONTACT_CARD', images: null, file: null },
  { contentType: 'FORWARD', images: null, file: null },
];

const boundaries: ChatItemData[] = [
  {
    type: 'system',
    msgId: 10,
    isSelf: false,
    name: '',
    text: '',
    time: '',
    createdAtMs: 0,
    contentType: 'SYSTEM',
    images: null,
    file: null,
  },
  {
    type: 'system',
    msgId: 10,
    isSelf: false,
    name: '',
    text: '',
    time: '',
    createdAtMs: 0,
    contentType: 'SYSTEM',
    images: null,
    file: null,
    deletionType: 'USER_RETRACTION',
  },
  { type: 'serverGap', msgId: 10, left: 9, right: 12, state: 'SERVER_PENDING' },
  { type: 'serverGap', msgId: 10, left: 9, right: 12, state: 'SERVER_UNAVAILABLE' },
];

describe('tailActivityGrouping', () => {
  it('continues only the self side after self text, regardless of the primary peer', () => {
    for (const primary of [PEER, null]) {
      expect(tailActivityGrouping(textMessage({ isSelf: true }), primary)).toEqual({
        hasPreviousMessage: true,
        selfContinuation: true,
        peerContinuation: false,
      });
    }
  });

  it('continues only the peer side after text from the exact primary peer', () => {
    expect(tailActivityGrouping(textMessage(), PEER)).toEqual({
      hasPreviousMessage: true,
      selfContinuation: false,
      peerContinuation: true,
    });
  });

  it('does not continue when the primary peer is unknown', () => {
    expect(tailActivityGrouping(textMessage(), null)).toEqual(noContinuation);
  });

  it('does not group different senders or the same account in another namespace', () => {
    for (const primary of [
      { account: 'bob', namespaceId: 2 },
      { account: 'alice', namespaceId: 0 },
    ]) {
      expect(tailActivityGrouping(textMessage(), primary)).toEqual(noContinuation);
    }
  });

  it('recalculates continuation when the primary peer changes on the same host', () => {
    const host = textMessage();
    expect(tailActivityGrouping(host, PEER).peerContinuation).toBe(true);
    expect(tailActivityGrouping(host, { account: 'bob', namespaceId: 2 }))
      .toEqual(noContinuation);
    expect(tailActivityGrouping(host, null)).toEqual(noContinuation);
    expect(tailActivityGrouping(host, PEER).peerContinuation).toBe(true);
  });

  it.each(nonTextContent)('starts both sides after $contentType content', (content) => {
    for (const isSelf of [true, false]) {
      const host: ChatItemData = { ...textMessage({ isSelf }), ...content };
      expect(tailActivityGrouping(host, PEER)).toEqual(noContinuation);
    }
  });

  it.each(boundaries)('has no previous message after boundary %#', (host) => {
    expect(tailActivityGrouping(host, PEER)).toEqual({
      hasPreviousMessage: false,
      selfContinuation: false,
      peerContinuation: false,
    });
  });
});
