import { TestBed } from '@angular/core/testing';
import { firstValueFrom, NEVER } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { MessageRepository } from '../../services/message-repository.service';
import { ThreadSendOutbox } from '../../services/thread-send-outbox.service';
import type { Message } from '../../services/model';
import { HttpItemSource } from './http-item-source';
import { parseSourceMessage } from './source-message';

const raw: Message = {
  seq: 1,
  originSeq: null,
  namespaceId: 0,
  publisherNamespaceId: 0,
  profileNamespaceId: 0,
  profileRev: 1,
  threadId: 42,
  creator: { account: 'alice', namespaceId: 0 },
  createdAt: 1,
  updatedAt: 1,
  isDeleted: false,
  localState: 'READY',
  contentType: 'PURE_TEXT',
  content: JSON.stringify({ text: 'hello' }),
};

describe('source message decoding', () => {
  it('parses before the atomic commit and uses only its live slots', async () => {
    const events: string[] = [];
    let fail = false;
    const candidate = {
      ...raw,
      get content() {
        events.push('decode');
        return raw.content;
      },
    };
    const tombed = { ...raw, seq: 2 };
    const page = {
      threadId: 42,
      messages: [candidate, tombed],
      scan: { left: 0, right: 2 },
      gaps: [],
    };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MessageRepository,
          useValue: {
            async commitMessagePage(input: typeof page) {
              expect(input).toBe(page);
              events.push('commit');
              if (fail) throw new Error('write failed');
              return {
                messages: [{ ...raw, content: '{"text":"persisted"}' }],
                ranges: [],
              };
            },
          },
        },
        { provide: ThreadSendOutbox, useValue: { forThread: () => [] } },
      ],
    });
    const signal = new AbortController().signal;
    const source = new HttpItemSource(
      42,
      TestBed.inject(MessageRepository),
      TestBed.inject(ThreadSendOutbox),
      signal,
      NEVER,
      { queryQuoteChain: () => NEVER, queryBySeqs: () => NEVER, queryMessageHistoryPage: () => NEVER },
    );
    Object.assign(source, {
      queryHistory: async () => ({
        items: page.messages,
        pendingPages: [page],
        hasOld: false,
        hasNew: false,
      }),
    });
    const load = () => source.loadWindow({ kind: 'latest', count: 20 }, signal);
    expect((await load()).older).toEqual([
      { ...raw, content: { text: 'persisted' } },
    ]);
    expect(events.slice(0, 2)).toEqual(['decode', 'commit']);
    expect(events.filter((event) => event === 'commit')).toHaveLength(1);
    events.length = 0;
    fail = true;
    await expect(load()).rejects.toThrow('write failed');
    expect(events).toEqual(['decode', 'commit']);
    source.destroy();
  });
  it('uses cached slots without further repository calls on every history path', async () => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MessageRepository,
          useValue: {},
        },
        { provide: ThreadSendOutbox, useValue: { forThread: () => [] } },
      ],
    });
    const signal = new AbortController().signal;
    const source = new HttpItemSource(
      42,
      TestBed.inject(MessageRepository),
      TestBed.inject(ThreadSendOutbox),
      signal,
      NEVER,
      { queryQuoteChain: () => NEVER, queryBySeqs: () => NEVER, queryMessageHistoryPage: () => NEVER },
    );
    const gap = {
      kind: 'serverGap',
      left: 3,
      right: 4,
      state: 'SERVER_PENDING',
    } as const;
    Object.assign(source, {
      queryHistory: async () => ({
        pendingPages: [],
        items: [raw, { ...raw, seq: 3, isDeleted: true }, gap],
        hasOld: false,
        hasNew: false,
        activityCoverage: { coveredAfter: 0, hasMore: false },
        gapCoverage: { scannedThrough: 4, hasMore: false },
      }),
    });
    const items = [{ ...raw, content: { text: 'hello' } }, gap];
    expect(
      (await source.loadWindow({ kind: 'latest', count: 20 }, signal)).older,
    ).toEqual(items);
    expect(await firstValueFrom(source.requestOlder(5, 20))).toMatchObject({
      items,
    });
    expect(await firstValueFrom(source.requestNewer(0, 20))).toMatchObject({
      items,
    });
    expect(
      await source.requestGapPage(
        { left: 0, right: 4, count: 20, direction: 'newer' },
        signal,
      ),
    ).toEqual({ items, scannedThrough: 4, hasMore: false });
    expect(
      await source.requestActivity(
        { renderId: 'a', requestId: 'r', start: 4, end: 0, facts: [] },
        signal,
      ),
    ).toMatchObject({ items, coveredAfter: 0 });
    expect(typeof raw.content).toBe('string');
    source.destroy();
  });

  it('decodes card payloads and preserves coordinates for malformed content', () => {
    const contact = {
      account: 'a',
      domain: 'example.org',
      publicKey: 'k',
      displayName: 'Alice',
      bio: '',
    };
    const forward = { bundleId: '1', summaryLines: ['hello'], messageCount: 1 };
    expect(
      parseSourceMessage({
        ...raw,
        contentType: 'CONTACT_CARD',
        content: JSON.stringify(contact),
      }).content,
    ).toEqual(contact);
    expect(
      parseSourceMessage({
        ...raw,
        contentType: 'FORWARD',
        content: JSON.stringify(forward),
      }).content,
    ).toEqual(forward);
    expect(
      parseSourceMessage({
        ...raw,
        contentType: 'LINK',
        content: 'https://example.org',
      }).content,
    ).toMatchObject({ url: 'https://example.org' });
    expect(
      parseSourceMessage({
        ...raw,
        contentType: 'CONTACT_CARD',
        content: '{}',
      }),
    ).toMatchObject({ seq: 1, content: null });
  });
});
