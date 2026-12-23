import type { Message } from '../../services/model';
import {
  canCopyMessage,
  messageCopyBody,
  selectedMessagesCopyText,
} from './message-copy';
import { parseSourceMessage } from './source-message';

const labels = {
  photo: '[图片]',
  video: '[视频]',
  voice: '[语音]',
  file: '[文件]',
  call: '[通话]',
  system: '[系统消息]',
  forward: '[聊天记录]',
};

function message(
  contentType: Message['contentType'],
  content: string | object,
  overrides: Partial<Omit<Message, 'contentType' | 'content'>> = {},
) {
  const createdAt = new Date(2026, 6, 31, 14, 3).getTime();
  return parseSourceMessage({
    threadId: 1,
    seq: 1,
    originSeq: null,
    namespaceId: 0,
    publisherNamespaceId: 0,
    profileNamespaceId: 0,
    profileRev: 1,
    creator: { account: 'alice', namespaceId: 0 },
    createdAt,
    updatedAt: createdAt,
    isDeleted: false,
    localState: 'READY',
    contentType,
    content: typeof content === 'string' ? content : JSON.stringify(content),
    ...overrides,
  });
}

const image = {
  url: '/uploads/private-token',
  name: 'photo.jpg',
  size: 42,
  mimeType: 'image/jpeg',
  w: 100,
  h: 100,
};

describe('message copy', () => {
  it('copies visible mentions and line breaks without the entity target', () => {
    const text = message('PURE_TEXT', {
      text: '  你好\n[@张三](somfp://user/12/zhangsan)  ',
    });
    expect(canCopyMessage(text)).toBe(true);
    expect(messageCopyBody(text, labels)).toBe('你好\n@张三');
  });

  it('trims and deduplicates link fields, including legacy bare URLs', () => {
    const url = 'https://example.org';
    const link = message('LINK', {
      title: ' Title ',
      description: 'Title',
      url,
    });
    expect(messageCopyBody(link, labels)).toBe(`Title\n${url}`);
    expect(messageCopyBody(message('LINK', url), labels)).toBe(url);
  });

  it('copies only the contact address or forward count', () => {
    const contact = message('CONTACT_CARD', {
      account: 'alice',
      domain: 'example.org',
      publicKey: 'key',
      displayName: 'Alice',
      bio: '',
    });
    const forward = message('FORWARD', {
      bundleId: 'bundle-1',
      summaryLines: ['张三：你好'],
      messageCount: 6,
    });
    expect(messageCopyBody(contact, labels)).toBe('alice@example.org');
    expect(messageCopyBody(forward, labels)).toBe('[聊天记录] 6');
  });

  it('reserves readable media descriptions for transcripts and omits storage URLs', () => {
    const video = {
      ...image,
      name: 'clip.mp4',
      mimeType: 'video/mp4',
      duration: 4,
    };
    const audio = {
      ...image,
      name: 'voice.ogg',
      mimeType: 'audio/ogg',
      duration: 65,
    };
    const file = { ...image, name: '计划.pdf', mimeType: 'application/pdf' };
    const gallery = {
      items: [
        { ...image, kind: 'IMAGE' },
        { ...video, kind: 'VIDEO' },
      ],
    };
    for (const [source, expected] of [
      [message('IMAGE', image), '[图片] photo.jpg'],
      [message('VIDEO', video), '[视频] clip.mp4'],
      [message('AUDIO', audio), '[语音] 1:05'],
      [message('FILE', file), '[文件] 计划.pdf'],
      [message('GALLERY', gallery), '[图片] × 2'],
    ] as const) {
      expect(canCopyMessage(source)).toBe(false);
      expect(messageCopyBody(source, labels)).toBe(expected);
    }
  });

  it('distinguishes terminal calls from ordinary system messages in copies and transcripts', () => {
    const caller = {
      account: 'alice',
      publisherNamespaceId: 0,
      profileNamespaceId: 1,
      profileRev: 0,
    };
    const callee = { ...caller, account: 'bob' };
    const call = message('SYSTEM', {
      type: 'CALL_ENDED',
      callId: '550e8400-e29b-41d4-a716-446655440000',
      caller,
      callee,
      mediaType: 'AUDIO',
      initiatedAt: 100,
      endedAt: 500,
      outcome: 'missed',
    });
    const ordinary = message(
      'SYSTEM',
      { type: 'FRIEND_ADDED', participants: [caller, callee] },
      { seq: 2 },
    );
    expect(ordinary.content).not.toBeNull();
    expect(messageCopyBody(call, labels)).toBe(labels.call);
    expect(messageCopyBody(ordinary, labels)).toBe(labels.system);
    const transcript = selectedMessagesCopyText(
      [call, ordinary],
      labels,
      () => 'Alice',
    );
    expect(transcript).toContain(labels.call);
    expect(transcript).toContain(labels.system);
    expect(transcript).not.toContain('callId');
  });

  it('uses safe fallbacks for malformed envelopes', () => {
    expect(messageCopyBody(message('PURE_TEXT', 'invalid'), labels)).toBe('');
    expect(messageCopyBody(message('CONTACT_CARD', {}), labels)).toBe('');
    expect(messageCopyBody(message('FORWARD', {}), labels)).toBe(
      labels.forward,
    );
    expect(messageCopyBody(message('FILE', {}), labels)).toBe(labels.file);
    expect(messageCopyBody(message('AUDIO', {}), labels)).toBe(labels.voice);
    expect(messageCopyBody(message('GALLERY', {}), labels)).toBe(labels.photo);
    expect(messageCopyBody(message('SYSTEM', {}), labels)).toBe(labels.system);
  });

  it('orders by sequence, resolves senders and skips deleted rows', () => {
    const first = message('PURE_TEXT', { text: '你好' });
    const deleted = message(
      'PURE_TEXT',
      { text: 'hidden' },
      { seq: 2, isDeleted: true },
    );
    const last = message('IMAGE', image, {
      seq: 3,
      creator: { account: 'bob', namespaceId: 0 },
      createdAt: new Date(2026, 6, 31, 14, 2).getTime(),
    });
    expect(canCopyMessage(deleted)).toBe(false);
    expect(messageCopyBody(deleted, labels)).toBe('');
    expect(
      selectedMessagesCopyText(
        [last, deleted, first],
        labels,
        (row) => row.creator.account,
      ),
    ).toBe(
      '[2026-07-31 14:03] alice\n你好\n\n[2026-07-31 14:02] bob\n[图片] photo.jpg',
    );
  });

  it('rejects a selection spanning threads', () => {
    const first = message('PURE_TEXT', { text: 'one' });
    const other = message('PURE_TEXT', { text: 'two' }, { threadId: 2 });
    expect(() =>
      selectedMessagesCopyText([first, other], labels, () => 'Alice'),
    ).toThrow('Copy selection must belong to one thread');
  });
});
