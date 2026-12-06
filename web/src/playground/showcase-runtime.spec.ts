import { firstValueFrom } from 'rxjs';
import { ShowcaseRuntime } from './showcase-runtime';
import {
  directShowcaseMessages,
  groupShowcaseMessages,
  groupShowcaseReplies,
} from './showcase-fixtures';
import { thread } from './fixtures';

describe('ShowcaseRuntime', () => {
  it('opens the original conversation at its existing read position', async () => {
    const runtime = new ShowcaseRuntime();
    runtime.reset(thread, directShowcaseMessages);
    const source = runtime.createSource(thread, 0, {
      onNewerAvailable: () => {},
    });
    expect((await source.prepareEntry()).lastReadSeq).toBe(2);
    const rows = await source.loadWindow({ kind: 'cached', count: 20 });
    expect(rows.map((row) => row.data)).toEqual(directShowcaseMessages);
    source.destroy?.();
  });

  it('publishes a text send through the same source and returns a publication receipt', async () => {
    const runtime = new ShowcaseRuntime();
    runtime.reset(thread, directShowcaseMessages);
    const available = vi.fn();
    const source = runtime.createSource(thread, 0, {
      onNewerAvailable: available,
    });
    const result = await runtime.sendIntent({
      threadId: 1,
      clientMessageId: 'demo-send',
      item: {
        type: 'PURE_TEXT',
        content: JSON.stringify({
          text: 'All checks passed.\nDeploying now 😄',
        }),
      },
    });
    expect(result.data.message).toEqual({
      threadId: 1,
      seq: 3,
      clientMessageId: 'demo-send',
    });
    expect(available).toHaveBeenCalledWith(3, 2);
    const update = await firstValueFrom(source.requestNewer(2, 20));
    expect(update.kind).toBe('items');
    if (update.kind === 'items')
      expect(update.items[0].data).toMatchObject({
        name: 'Alice',
        sender: { kind: 'snapshot', account: 'Alice' },
      });
    source.destroy?.();
  });

  it('reports pending authors and retires them through history coverage', () => {
    const runtime = new ShowcaseRuntime();
    runtime.reset(thread, directShowcaseMessages);
    const head = vi.fn();
    const subscription = runtime.historyHead$.subscribe(head);
    const covered = vi.fn();
    runtime.createSource(thread, 0, {
      onNewerAvailable: () => {},
      onHistoryIntervalStarted: () => covered,
    });
    runtime.announce(4, 'Noah');
    expect(head).toHaveBeenCalledWith({
      threadId: 1,
      seq: 4,
      author: { account: 'Noah', namespaceId: 0 },
    });
    runtime.append([groupShowcaseMessages[0]]);
    expect(covered).toHaveBeenCalledWith(4, 4);
    subscription.unsubscribe();
  });

  it('does not publish reset data into the previous scene source', async () => {
    const runtime = new ShowcaseRuntime();
    runtime.reset(thread, directShowcaseMessages);
    const available = vi.fn();
    const oldSource = runtime.createSource(thread, 0, {
      onNewerAvailable: available,
    });
    runtime.reset(thread, []);
    runtime.append([groupShowcaseMessages[0]]);
    expect(available).not.toHaveBeenCalled();
    expect(
      (await oldSource.loadWindow({ kind: 'cached', count: 20 })).length,
    ).toBe(2);
    oldSource.destroy?.();
  });

  it('retains the original follow-up batch rather than repeating the initial conversation', () => {
    expect(groupShowcaseReplies.map((row) => row.text)).toEqual([
      'Zero drops on EU node.',
      'Scroll anchor stayed rock solid.',
      'Android wake-up sync took 180ms.',
      'Looks ready to tag v1!',
    ]);
    expect(groupShowcaseReplies.map((row) => row.msgId)).toEqual([
      11, 12, 13, 14,
    ]);
  });

  it('keeps the original group identities and avatar fixtures', () => {
    expect(groupShowcaseMessages.map((row) => row.name)).toEqual([
      'Noah',
      'Liam',
      'Ivy',
      'Jordan',
      'Noah',
      'Liam',
      'Alice',
    ]);
    expect(groupShowcaseMessages[0].text).toBe(
      'Morning team, federation v1 smoke test is starting.',
    );
  });
});
