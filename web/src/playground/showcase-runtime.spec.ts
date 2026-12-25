import { firstValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { ShowcaseRuntime } from './showcase-runtime';
import {
  directShowcaseMessages,
  groupShowcaseMessages,
  groupShowcaseReplies,
} from './showcase-fixtures';
import { thread } from './fixtures';

describe('ShowcaseRuntime', () => {
  it('reads the local conversation in either direction with exclusive anchors', async () => {
    const runtime = new ShowcaseRuntime();
    runtime.reset(thread, directShowcaseMessages);
    expect(await runtime.getMessageEndSeq(1)).toBe(2);
    expect(await runtime.getMessageRanges(1)).toEqual([
      { threadId: 1, left: 0, right: 2, state: 'LOCAL_COVERED' },
    ]);
    expect(await runtime.queryCachedMessages(1, 'desc', 20, 2)).toEqual([
      directShowcaseMessages[0],
    ]);
    expect(await runtime.queryCachedMessages(1, 'asc', 20, 1)).toEqual([
      directShowcaseMessages[1],
    ]);
  });

  it('publishes text and returns a receipt for the new committed coordinate', async () => {
    const runtime = new ShowcaseRuntime();
    runtime.reset(thread, directShowcaseMessages);
    const available = firstValueFrom(runtime.appended);
    const result = await firstValueFrom(
      runtime.sendIntent({
        threadId: 1,
        clientMessageId: 'demo-send',
        item: {
          type: 'PURE_TEXT',
          content: JSON.stringify({ text: 'Deploying now 😄' }),
        },
      }),
    );
    expect(result.data.message).toEqual({
      threadId: 1,
      seq: 3,
      clientMessageId: 'demo-send',
    });
    expect(await available).toBe(3);
    expect(await runtime.getCachedMessage(1, 3)).toMatchObject({
      creator: { account: 'Alice' },
      contentType: 'PURE_TEXT',
      content: JSON.stringify({ text: 'Deploying now 😄' }),
    });
  });

  it('announces pending authors before publishing the original follow-up batch', async () => {
    const runtime = new ShowcaseRuntime();
    runtime.reset({ ...thread, threadId: 2 }, groupShowcaseMessages);
    const head = firstValueFrom(runtime.historyHead$);
    runtime.announce(11, 'Noah');
    expect(await head).toEqual({
      threadId: 2,
      seq: 11,
      author: { account: 'Noah', namespaceId: 0 },
    });
    expect(await runtime.getMessageEndSeq(2)).toBe(10);
    runtime.append(groupShowcaseReplies);
    const replies = await runtime.queryCachedMessages(2, 'asc', 20, 10);
    expect(replies.map((row) => row.seq)).toEqual([11, 12, 13, 14]);
    expect(replies.map((row) => row.creator?.account)).toEqual([
      'Noah',
      'Liam',
      'Ivy',
      'Jordan',
    ]);
    runtime.reset(thread, directShowcaseMessages);
    expect(await runtime.queryCachedMessages(2, 'asc', 20)).toEqual([]);
    expect(await runtime.getMessageEndSeq(2)).toBe(0);
  });
});
