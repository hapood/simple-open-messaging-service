import { TestBed } from '@angular/core/testing';
import { firstValueFrom, lastValueFrom, Subject, toArray } from 'rxjs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { MessageRepository } from '../../services/message-repository.service';
import { ThreadSendOutbox } from '../../services/thread-send-outbox.service';
import { HttpItemSource } from './http-item-source';
import type { TombCommit } from './source-tombs';

type Query = HttpItemSource['queryHistory'];
type History = Awaited<ReturnType<Query>>;
const empty: History = {
  items: [],
  pendingPages: [],
  hasOld: true,
  hasNew: false,
};
const latest = { kind: 'latest', count: 12 } as const;

function setup() {
  const commits = new Subject<TombCommit>();
  const commitMessagePage = vi.fn<MessageRepository['commitMessagePage']>();
  const forThread = vi.fn<ThreadSendOutbox['forThread']>().mockReturnValue([]);
  TestBed.configureTestingModule({
    providers: [
      { provide: MessageRepository, useValue: { commitMessagePage } },
      { provide: ThreadSendOutbox, useValue: { forThread } },
    ],
  });
  function bind(lifetime = new AbortController()) {
    const source = new HttpItemSource(
      42,
      TestBed.inject(MessageRepository),
      TestBed.inject(ThreadSendOutbox),
      lifetime.signal,
      commits,
      { queryQuoteChain: vi.fn(), queryBySeqs: vi.fn(), queryMessageHistoryPage: vi.fn() },
    );
    onTestFinished(() => source.destroy());
    // Isolate subscription and lifetime handling from storage and HTTP.
    const query = vi.fn<Query>().mockResolvedValue(empty);
    source['queryHistory'] = query;
    return { source, lifetime, query };
  }
  return { ...bind(), bind, commits, commitMessagePage, forThread };
}

describe('HttpItemSource page subscriptions', () => {
  it.each([0, -1])(
    'proves the older boundary at %i without a query',
    async (cursor) => {
      const { source, query } = setup();
      expect(await firstValueFrom(source.requestOlder(cursor, 5))).toEqual({
        kind: 'items',
        items: [],
        hasMore: false,
      });
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('forwards positive older and zero newer cursors and selects directional evidence even on empty pages', async () => {
    const { source, query } = setup();
    expect(await firstValueFrom(source.requestOlder(1, 7))).toEqual({
      kind: 'items',
      items: [],
      hasMore: true,
    });
    expect(await firstValueFrom(source.requestNewer(0, 9))).toEqual({
      kind: 'items',
      items: [],
      hasMore: false,
    });
    expect(query.mock.calls.map(([request]) => request)).toEqual([
      { kind: 'older', before: 1, count: 7 },
      { kind: 'newer', after: 0, count: 9 },
    ]);
  });

  it('emits one error result, completes and retries only on a fresh subscription', async () => {
    const { source, query } = setup();
    const error = new Error('offline');
    query.mockRejectedValueOnce(error);
    const page = source.requestNewer(8, 4).pipe(toArray());
    expect(await lastValueFrom(page)).toEqual([{ kind: 'error', error }]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(await lastValueFrom(page)).toEqual([
      { kind: 'items', items: [], hasMore: false },
    ]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][0]).toEqual(query.mock.calls[0][0]);
  });

  it('skips queued work if unsubscribed immediately', async () => {
    const { source, query } = setup();
    source.requestNewer(7, 5).subscribe().unsubscribe();
    await Promise.resolve();
    expect(query).not.toHaveBeenCalled();
  });

  it('aborts only the retired subscription and ignores its late pending page', async () => {
    const { source, query, commitMessagePage, forThread } = setup();
    const stale = new Subject<History>();
    const fresh = new Subject<History>();
    query
      .mockImplementationOnce(() => firstValueFrom(stale))
      .mockImplementationOnce(() => firstValueFrom(fresh));
    const page = source.requestNewer(7, 5);
    const next = vi.fn();
    const retired = page.subscribe(next);
    const replacement = firstValueFrom(page);
    await Promise.resolve();
    retired.unsubscribe();
    expect(query.mock.calls[0][1].aborted).toBe(true);
    expect(query.mock.calls[1][1].aborted).toBe(false);
    stale.next({
      ...empty,
      pendingPages: [
        { threadId: 42, scan: { left: 7, right: 8 }, gaps: [], messages: [] },
      ],
    });
    fresh.next({ ...empty, hasNew: true });
    expect(await replacement).toEqual({
      kind: 'items',
      items: [],
      hasMore: true,
    });
    expect(next).not.toHaveBeenCalled();
    expect(commitMessagePage).not.toHaveBeenCalled();
    expect(forThread).toHaveBeenCalledTimes(1);
  });
});

describe('HttpItemSource binding lifetime', () => {
  it('rejects an already-aborted binding before observing commits', () => {
    const { source, bind, commits } = setup();
    source.destroy();
    const lifetime = new AbortController();
    lifetime.abort(new Error('expired'));
    expect(() => bind(lifetime)).toThrow('expired');
    expect(commits.observed).toBe(false);
  });

  it.each(['destroy', 'abort'])(
    '%s closes pending and future demand without stopping a same-thread sibling',
    async (stop) => {
      const { source, lifetime, query, commits, bind } = setup();
      const sibling = bind();
      const pending = new Subject<History>();
      query.mockImplementation(() => firstValueFrom(pending));
      sibling.query.mockImplementation(() => firstValueFrom(pending));
      const complete = vi.fn();
      const next = vi.fn();
      source.tombs.subscribe({ complete });
      sibling.source.tombs.subscribe(next);
      const page = source.requestNewer(4, 10).pipe(toArray());
      const retired = lastValueFrom(page);
      const active = firstValueFrom(sibling.source.requestNewer(4, 10));
      await Promise.resolve();
      if (stop === 'destroy') source.destroy();
      else lifetime.abort();
      expect(query.mock.calls[0][1].aborted).toBe(true);
      expect(sibling.query.mock.calls[0][1].aborted).toBe(false);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(await retired).toEqual([]);
      expect(await lastValueFrom(page)).toEqual([]);
      await expect(
        source.loadWindow(latest, sibling.lifetime.signal),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(query).toHaveBeenCalledTimes(1);
      commits.next({
        threadId: 42,
        deletions: [{ seq: 4, type: 'USER_RETRACTION' }],
      });
      expect(next).toHaveBeenCalledWith(new Map([[4, 'USER_RETRACTION']]));
      pending.next(empty);
      expect(await active).toEqual({
        kind: 'items',
        items: [],
        hasMore: false,
      });
      sibling.source.destroy();
      expect(commits.observed).toBe(false);
    },
  );

  it('cancels a window during a pending commit without waiting for storage or cancelling the binding', async () => {
    const { source, query, lifetime, commitMessagePage, forThread } = setup();
    const started = new Subject<void>();
    const committing = firstValueFrom(started);
    const storage = new Subject<
      Awaited<ReturnType<MessageRepository['commitMessagePage']>>
    >();
    commitMessagePage.mockImplementation(() => {
      started.next();
      return firstValueFrom(storage);
    });
    const page = {
      threadId: 42,
      scan: { left: 0, right: 3 },
      gaps: [],
      messages: [],
    };
    query.mockResolvedValueOnce({ ...empty, pendingPages: [page] });
    const request = new AbortController();
    const result = source.loadWindow(latest, request.signal);
    await committing;
    const reason = new Error('superseded');
    request.abort(reason);
    await expect(result).rejects.toBe(reason);
    expect(commitMessagePage.mock.calls[0][1]?.aborted).toBe(true);
    storage.next({ messages: [], ranges: [] });
    expect(forThread).not.toHaveBeenCalled();
    await expect(
      source.loadWindow(latest, lifetime.signal),
    ).resolves.toMatchObject({ hasOld: true });
  });
});
