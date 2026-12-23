import '@angular/compiler';
import { NEVER, Subject, finalize, of } from 'rxjs';
import type { TombCommit } from '../message-thread/source-tombs';
import { describe, expect, it, vi } from 'vitest';
import type {
  QuoteChainPage,
  QuoteChainRequest,
} from '../../../../../shared/quote-chain';
import type { Message } from '../../services/model';
import type { HistoryAnchor } from '../../../../../shared/quote-chain';
import type {
  QuoteEvidence,
  QuoteTarget,
  SparseCommit,
} from '../../services/client-storage';
import { QuoteChainSource } from './quote-chain-source';

const request: QuoteChainRequest = {
  threadId: 7,
  target: { kind: 'local', seq: 9 },
  take: 5,
};
const signal = new AbortController().signal;
function message(seq: number, originSeq?: number, namespaceId = 0): Message {
  return {
    seq,
    threadId: 7,
    namespaceId: 0,
    publisherNamespaceId: 0,
    originSeq: null,
    profileNamespaceId: 0,
    profileRev: 1,
    creator: { account: 'ada', namespaceId: 0 },
    contentType: 'PURE_TEXT',
    content: JSON.stringify({
      text: String(seq),
      quote: originSeq ? { namespaceId, originSeq } : undefined,
    }),
    createdAt: 1,
    updatedAt: 1,
    isDeleted: false,
    localState: 'READY',
  };
}
const remote = { ...message(3, 22), publisherNamespaceId: 8, originSeq: 17 };
const root = message(9, 17, 8);
const target = { kind: 'origin', namespaceId: 8, originSeq: 17 } as const;
function setup(
  cache: Message[] = [],
  data: QuoteChainPage<Message> = { items: [], hasMore: false },
) {
  let evidence: QuoteEvidence | undefined;
  const repo = {
    readQuoteTarget: vi.fn(
      async (threadId: number, anchor: HistoryAnchor): Promise<QuoteTarget> => {
        const message = cache.find(
          (m) =>
            m.threadId === threadId &&
            (anchor.kind === 'local'
              ? m.seq === anchor.seq
              : m.publisherNamespaceId === anchor.namespaceId &&
                m.originSeq === anchor.originSeq),
        );
        if (message) return { kind: 'message', message };
        return evidence?.outcome;
      },
    ),
    commitTargets: vi.fn(
      async (
        rows: Message[],
        terminal?: QuoteEvidence,
      ): Promise<SparseCommit> => {
        evidence = terminal;
        return { messages: rows, target: terminal?.outcome };
      },
    ),
  };
  const queryQuoteChain = vi.fn(() => of({ code: 0, message: '', data }));
  const commits = new Subject<TombCommit>();
  const binding = new AbortController();
  const source = new QuoteChainSource(
    repo,
    { queryQuoteChain },
    request.threadId,
    binding.signal,
    commits,
  );
  return { repo, source, queryQuoteChain, commits, binding };
}

describe('QuoteChainSource', () => {
  it('owns one thread subscription before reading and fences in-flight cached rows until abort', async () => {
    const { source, commits, binding } = setup([root]);
    const deleted = { seq: 9, type: 'USER_RETRACTION' as const };
    expect(commits.observed).toBe(true);
    commits.next({ threadId: 8, deletions: [deleted] });
    expect(source.isDeleted(9)).toBe(false);
    const reading = source.queryLocalQuoteChain(request, signal);
    commits.next({ threadId: 7, deletions: [deleted] });
    expect(await reading).toEqual({
      items: [{ kind: 'missing', target: request.target }],
      hasMore: false,
    });
    binding.abort();
    expect(commits.observed).toBe(false);
    await expect(
      source.queryLocalQuoteChain(request, signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('walks aliases, counts self and excludes the pagination seam without sorting', async () => {
    const { source, repo, queryQuoteChain } = setup([
      root,
      remote,
      message(22),
    ]);
    expect(
      await source.queryLocalQuoteChain({ ...request, take: 2 }, signal),
    ).toMatchObject({
      items: [{ message: { seq: 3 } }, { message: { seq: 9 } }],
      hasMore: true,
    });
    expect(
      await source.queryLocalQuoteChain(
        {
          ...request,
          target: { kind: 'local', seq: 22 },
          take: 1,
        },
        signal,
      ),
    ).toMatchObject({
      items: [{ message: { seq: 22, content: { text: '22' } } }],
      hasMore: false,
    });
    expect(repo.readQuoteTarget).toHaveBeenCalledWith(7, target);
    expect(queryQuoteChain).not.toHaveBeenCalled();
  });
  it('does not turn cache absence into terminal evidence or HTTP', async () => {
    const { source, queryQuoteChain } = setup([root]);
    expect(await source.queryLocalQuoteChain(request, signal)).toMatchObject({
      items: [{ message: { seq: 9 } }],
      hasMore: true,
    });
    expect(
      await source.queryLocalQuoteChain({ ...request, target }, signal),
    ).toEqual({ items: [], hasMore: true });
    expect(queryQuoteChain).not.toHaveBeenCalled();
  });
  it('stops cycles at the page boundary including target aliases', async () => {
    const { source } = setup([
      root,
      { ...remote, content: message(3, 9).content },
    ]);
    expect(
      await source.queryLocalQuoteChain(
        { ...request, target: { ...target, localSeq: 9 }, take: 2 },
        signal,
      ),
    ).toMatchObject({
      items: [{ message: { seq: 9 } }, { message: { seq: 3 } }],
      hasMore: false,
    });
  });
  it('commits sparse rows, reconciles by identity and retains server edge evidence', async () => {
    const { source, repo, queryQuoteChain } = setup([], {
      items: [
        { kind: 'message', message: root },
        { kind: 'message', message: remote },
      ],
      hasMore: true,
    });
    repo.commitTargets.mockResolvedValue({
      messages: [
        {
          ...remote,
          content: JSON.stringify({
            text: 'updated',
            quote: { namespaceId: 0, originSeq: 22 },
          }),
        },
        { ...root, profileRev: 2 },
      ],
    });
    expect(await source.queryServerQuoteChain(request, signal)).toMatchObject({
      items: [
        { message: { seq: 3, content: { text: 'updated' } } },
        { message: { seq: 9, profileRev: 2 } },
      ],
      hasMore: true,
    });
    expect(queryQuoteChain).toHaveBeenCalledWith(request);
    expect(repo.commitTargets).toHaveBeenCalledWith([root, remote]);
  });
  it('cuts off descendants suppressed by a concurrent tomb', async () => {
    const { source, repo } = setup([], {
      items: [
        { kind: 'message', message: root },
        { kind: 'message', message: remote },
        { kind: 'message', message: message(22) },
      ],
      hasMore: true,
    });
    repo.commitTargets.mockResolvedValue({ messages: [root, message(22)] });
    expect(await source.queryServerQuoteChain(request, signal)).toMatchObject({
      items: [{ kind: 'missing', target }, { message: { seq: 9 } }],
      hasMore: false,
    });
  });
  it.each(['missing', 'syncing'] as const)(
    'retains explicit %s evidence for local reads',
    async (kind) => {
      const data = { items: [{ kind, target }], hasMore: kind === 'syncing' };
      const { source, repo } = setup([root], data);
      const preview = { ...request, target, take: 1 };
      expect(await source.queryServerQuoteChain(preview, signal)).toEqual(data);
      expect(repo.commitTargets).toHaveBeenCalledWith([], {
        threadId: 7,
        outcome: data.items[0],
      });
      expect(repo.readQuoteTarget).not.toHaveBeenCalled();
      source.destroy();
      const reopened = new QuoteChainSource(
        repo,
        { queryQuoteChain: vi.fn() },
        7,
        signal,
        NEVER,
      );
      expect(await reopened.queryLocalQuoteChain(preview, signal)).toEqual(
        data,
      );
      reopened.destroy();
    },
  );
  it('uses the effective terminal slot from the same commit without another read', async () => {
    const outcome = { kind: 'syncing', target } as const;
    const { source, repo } = setup([], {
      items: [{ kind: 'message', message: root }, outcome],
      hasMore: true,
    });
    repo.commitTargets.mockResolvedValue({
      messages: [root],
      target: { kind: 'message', message: remote },
    });
    expect(await source.queryServerQuoteChain(request, signal)).toMatchObject({
      items: [{ message: { seq: 3 } }, { message: { seq: 9 } }],
      hasMore: true,
    });
    expect(repo.commitTargets).toHaveBeenCalledExactlyOnceWith([root], {
      threadId: 7,
      outcome,
    });
    expect(repo.readQuoteTarget).not.toHaveBeenCalled();
  });
  it('rejects omitted or skipped targets before commit', async () => {
    for (const items of [[], [{ kind: 'message' as const, message: remote }]]) {
      const { source, repo } = setup([], { items, hasMore: false });
      await expect(
        source.queryServerQuoteChain(request, signal),
      ).rejects.toThrow();
      expect(repo.commitTargets).not.toHaveBeenCalled();
    }
  });
  it('rejects foreign rows and out-of-bounds counts before commit', async () => {
    const { source, repo } = setup([], {
      items: [{ kind: 'message', message: { ...root, threadId: 8 } }],
      hasMore: false,
    });
    await expect(
      source.queryServerQuoteChain(request, signal),
    ).rejects.toThrow();
    await expect(
      source.queryLocalQuoteChain({ ...request, take: 51 }, signal),
    ).rejects.toThrow();
    expect(repo.commitTargets).not.toHaveBeenCalled();
  });
  it('unsubscribes on consumer abort and detaches local reads on destroy', async () => {
    const { source, repo, queryQuoteChain } = setup();
    const teardown = vi.fn();
    queryQuoteChain.mockReturnValue(NEVER.pipe(finalize(teardown)));
    const controller = new AbortController();
    const pending = source.queryServerQuoteChain(request, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(teardown).toHaveBeenCalledOnce();
    repo.readQuoteTarget.mockReturnValue(new Promise(() => {}));
    const read = source.queryLocalQuoteChain(request, signal);
    source.destroy();
    await expect(read).rejects.toMatchObject({ name: 'AbortError' });
  });
});
