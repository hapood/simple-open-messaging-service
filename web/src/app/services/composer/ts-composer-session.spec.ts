import { of, Subject, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { AccountComposerDraft } from '../../../../../shared/account-state';
import type { QuoteChainPage } from '../../../../../shared/quote-chain';
import type { TombCommit } from '../../components/message-thread/source-tombs';
import { BusinessCode } from '../biz-code';
import type { ClientStorage } from '../client-storage';
import type { LinkGenerationView } from '../link-card-generation.service';
import type { Message, StandardResponse } from '../model';
import type {
  ComposerHostEvent,
  ComposerSessionEvent,
} from './composer-session.contract';
import { TsComposerSession } from './ts-composer-session';

type QuoteTarget = Awaited<ReturnType<ClientStorage['readQuoteTarget']>>;

function makeMessage(
  threadId: number,
  seq: number,
  contentType = 'PURE_TEXT',
  content = '{"text":"Quoted [@Bob](somfp://user/0/bob)"}',
): Message {
  return {
    threadId,
    seq,
    originSeq: seq,
    namespaceId: 0,
    publisherNamespaceId: 0,
    profileNamespaceId: 0,
    profileRev: 1,
    contentType,
    content,
    createdAt: 1000,
    updatedAt: 1000,
    isDeleted: false,
    localState: 'CONFIRMED',
  } as unknown as Message;
}

function createHarness() {
  const store = new Map<number, AccountComposerDraft>();
  const drafts = {
    get: vi.fn((threadId: number) => store.get(threadId)),
    save: vi.fn(async (draft: AccountComposerDraft) => {
      if (draft.text.trim() || draft.quote) store.set(draft.threadId, draft);
      else store.delete(draft.threadId);
      return true;
    }),
    clear: vi.fn(async (threadId: number) => {
      store.delete(threadId);
      return true;
    }),
  };

  const repo = {
    readQuoteTarget: vi.fn<
      (threadId: number, anchor: { kind: 'local'; seq: number }) => Promise<QuoteTarget>
    >(async () => undefined),
    commitTargets: vi.fn(async (rows: Message[]) => ({
      messages: rows,
      target: undefined,
    })),
  };

  const transport = {
    queryQuoteChain: vi.fn<
      () => Observable<StandardResponse<QuoteChainPage<Message>>>
    >(() =>
      of({
        code: BusinessCode.OK,
        message: 'ok',
        data: { items: [], hasMore: false },
      }),
    ),
  };

  const tombs$ = new Subject<TombCommit>();
  const linkSnapshots = new Map<string, LinkGenerationView>();
  const links = {
    begin$: vi.fn((url: string) =>
      of<LinkGenerationView>({
        generationId: 'gen-1',
        status: 'pending',
        expiresAt: 99_999,
        polling: true,
        content: { url, title: 'T', description: 'D' },
      }),
    ),
    resume: vi.fn(),
    forget: vi.fn(),
    pause: vi.fn(),
    snapshot: vi.fn((id: string) => linkSnapshots.get(id)),
  };

  const session = new TsComposerSession({
    drafts,
    repo,
    transport,
    tombs$,
    links,
    sessionLifecycle: {
      capture: () => ({
        sessionId: 'session-1' as never,
        signal: new AbortController().signal,
      }),
      isCurrent: () => true,
    },
    now: () => 1000,
    createId: () => 'cid-1',
  });

  const sessionEvents: ComposerSessionEvent[] = [];
  const hostEvents: ComposerHostEvent[] = [];
  session.sessionEvents$.subscribe((e) => sessionEvents.push(e));
  session.hostEvents$.subscribe((e) => hostEvents.push(e));

  return {
    store,
    drafts,
    repo,
    transport,
    tombs$,
    links,
    linkSnapshots,
    session,
    sessionEvents,
    hostEvents,
  };
}

describe('TsComposerSession', () => {
  it('retains one composer UUID across bindings and rejects reuse after destroy', async () => {
    const { session, drafts } = createHarness();
    const id = session.composerId;
    expect(createHarness().session.composerId).not.toBe(id);
    await session.attach('first', 1);
    await session.detach('first', [{ kind: 'text', text: 'draft' }]);
    await session.attach('second', 2);
    expect(session.composerId).toBe(id);
    await session.detach('second', []);
    session.destroy();
    session.destroy();
    expect(drafts.save).toHaveBeenCalledTimes(2);
    await expect(session.attach('late', 3)).rejects.toThrow('destroyed');
  });
  it('saves only through detach and restores canonical segments + quote on re-attach', async () => {
    const { session, drafts, repo } = createHarness();
    repo.readQuoteTarget.mockResolvedValue({
      kind: 'message',
      message: makeMessage(7, 15),
    });

    const initial = await session.attach('ctx-1', 7);
    expect(initial.segments).toEqual([]);
    expect(initial.quote).toBeNull();

    await session.setQuote('ctx-1', 15);
    expect(drafts.save).not.toHaveBeenCalled();

    await session.detach('ctx-1', [
      { kind: 'text', text: 'Hello ' },
      { kind: 'mention', id: '0/alice', label: 'Alice' },
    ]);
    expect(drafts.save).toHaveBeenCalledExactlyOnceWith({
      threadId: 7,
      text: 'Hello [@Alice](somfp://user/0/alice)',
      quote: { seq: 15 },
      updatedAt: 1000,
    });

    const restored = await session.attach('ctx-2', 7);
    expect(restored.segments).toEqual([
      { kind: 'text', text: 'Hello ' },
      { kind: 'mention', id: '0/alice', label: 'Alice' },
    ]);
    expect(restored.quote).toEqual({ seq: 15, state: 'loading' });
    await vi.waitFor(() => {
      expect(repo.readQuoteTarget).toHaveBeenCalledTimes(2);
    });
  });

  it('subscribes to thread tombs BEFORE reading quote target so an in-flight tomb is terminal', async () => {
    const { session, repo, tombs$, sessionEvents } = createHarness();
    let resolveRead!: (value: QuoteTarget) => void;
    repo.readQuoteTarget.mockImplementationOnce(
      () =>
        new Promise<QuoteTarget>((resolve) => {
          resolveRead = resolve;
        }),
    );

    await session.attach('ctx-1', 11);
    const setPromise = session.setQuote('ctx-1', 88);

    // Tomb for another thread is ignored.
    tombs$.next({
      threadId: 99,
      deletions: [{ seq: 88, type: 'USER_RETRACTION' }],
    });
    // Tomb for this thread arrives while readQuoteTarget is still pending!
    tombs$.next({
      threadId: 11,
      deletions: [{ seq: 88, type: 'USER_RETRACTION' }],
    });

    // Late read resolves with a live message snapshot, which MUST NOT revert the tomb.
    resolveRead({ kind: 'message', message: makeMessage(11, 88) });
    await setPromise;

    const quoteEvents = sessionEvents.filter((e) => e.kind === 'quote');
    expect(quoteEvents.at(-1)).toEqual({
      kind: 'quote',
      contextId: 'ctx-1',
      quote: { seq: 88, state: 'missing' },
    });
  });

  it('fetches from server quote-chain when local quote target is absent and commits before re-reading', async () => {
    const { session, repo, transport, sessionEvents } = createHarness();
    const row = makeMessage(5, 22, 'IMAGE', '{}');
    repo.readQuoteTarget
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ kind: 'message', message: row });
    transport.queryQuoteChain.mockReturnValueOnce(
      of({
        code: BusinessCode.OK,
        message: 'ok',
        data: { items: [{ kind: 'message' as const, message: row }], hasMore: false },
      }),
    );

    await session.attach('ctx-1', 5);
    await session.setQuote('ctx-1', 22);

    expect(transport.queryQuoteChain).toHaveBeenCalledWith({
      threadId: 5,
      target: { kind: 'local', seq: 22 },
      take: 1,
    });
    expect(repo.commitTargets).toHaveBeenCalledWith([row]);
    const quoteEvents = sessionEvents.filter((e) => e.kind === 'quote');
    expect(quoteEvents.at(-1)).toEqual({
      kind: 'quote',
      contextId: 'ctx-1',
      quote: { seq: 22, state: 'ready', preview: { kind: 'photo' } },
    });
  });

  it('rejects send with quote-missing when quoted message is missing, keeping draft intact', async () => {
    const { session, repo, drafts, hostEvents, sessionEvents } = createHarness();
    repo.readQuoteTarget.mockResolvedValue({
      kind: 'missing',
      target: { kind: 'local', seq: 9 },
    });

    await session.attach('ctx-1', 3);
    await session.setQuote('ctx-1', 9);

    const outcome = await session.send('ctx-1', [
      { kind: 'text', text: 'Reply text' },
    ]);
    expect(outcome).toBe('rejected');
    expect(drafts.clear).not.toHaveBeenCalled();
    expect(hostEvents).toContainEqual({
      kind: 'sendRejected',
      contextId: 'ctx-1',
      reason: 'quote-missing',
    });
    expect(sessionEvents).toContainEqual({
      kind: 'sendRejected',
      contextId: 'ctx-1',
      reason: 'quote-missing',
    });
    expect(hostEvents.some((e) => e.kind === 'admitTextSend')).toBe(false);

    // User explicitly clears the missing quote and retries send -> succeeds.
    await session.clearQuote('ctx-1');
    const retry = await session.send('ctx-1', [
      { kind: 'text', text: 'Reply text' },
    ]);
    expect(retry).toBe('sent');
    expect(hostEvents).toContainEqual({
      kind: 'admitTextSend',
      sessionId: 'session-1',
      contextId: 'ctx-1',
      threadId: 3,
      clientMessageId: 'cid-1',
      canonicalText: 'Reply text',
    });
  });

  it('emits jumpToQuote when activateQuote is invoked and includes quoteSeq on valid quoted send', async () => {
    const { session, repo, hostEvents, drafts } = createHarness();
    repo.readQuoteTarget.mockResolvedValue({
      kind: 'message',
      message: makeMessage(4, 33),
    });

    await session.attach('ctx-1', 4);
    await session.setQuote('ctx-1', 33);
    await session.activateQuote('ctx-1');

    expect(hostEvents).toContainEqual({
      kind: 'jumpToQuote',
      contextId: 'ctx-1',
      seq: 33,
    });

    const outcome = await session.send('ctx-1', [
      { kind: 'text', text: '  Agreed ' },
      { kind: 'mention', id: '0/bob', label: 'Bob' },
      { kind: 'text', text: '  ' },
    ]);
    expect(outcome).toBe('sent');
    expect(drafts.clear).toHaveBeenCalledExactlyOnceWith(4);
    expect(hostEvents).toContainEqual({
      kind: 'admitTextSend',
      sessionId: 'session-1',
      contextId: 'ctx-1',
      threadId: 4,
      clientMessageId: 'cid-1',
      canonicalText: 'Agreed [@Bob](somfp://user/0/bob)',
      quoteSeq: 33,
    });
  });

  it('keeps link generation handles strictly in memory and never persists them to drafts', async () => {
    const { session, drafts, linkSnapshots, hostEvents } = createHarness();
    linkSnapshots.set('gen-1', {
      generationId: 'gen-1',
      status: 'succeeded',
      expiresAt: 5000,
      polling: false,
      favicon: '/fav.png',
      content: { url: 'https://example.com', title: 'Ex', description: '' },
    });

    await session.attach('ctx-1', 12);
    await session.setDetectedLink('ctx-1', 'https://example.com');
    await session.openLinkCard('ctx-1', [
      { kind: 'text', text: 'Check https://example.com' },
    ]);
    expect(hostEvents).toContainEqual({
      kind: 'openLinkCard',
      contextId: 'ctx-1',
      url: 'https://example.com',
      text: 'Check https://example.com',
      generationId: 'gen-1',
    });

    await session.detach('ctx-1', [
      { kind: 'text', text: 'Check https://example.com' },
    ]);
    const saved = drafts.save.mock.calls[0]?.[0];
    expect(saved).toEqual({
      threadId: 12,
      text: 'Check https://example.com',
      updatedAt: 1000,
    });
    expect('link' in (saved ?? {})).toBe(false);

    // Within the same running session, re-attaching matches the URL from text against in-memory threadLinks.
    const snap = await session.attach('ctx-2', 12);
    expect(snap.link).toEqual({
      url: 'https://example.com',
      status: 'succeeded',
      generationId: 'gen-1',
      expiresAt: 5000,
      favicon: '/fav.png',
      triggered: true,
    });
  });

  it('ignores commands from stale or detached contextIds', async () => {
    const { session, hostEvents } = createHarness();
    await session.attach('ctx-1', 1);
    await session.attach('ctx-2', 2);

    const staleSend = await session.send('ctx-1', [
      { kind: 'text', text: 'stale' },
    ]);
    expect(staleSend).toBe('empty');
    expect(hostEvents.filter((e) => e.kind === 'admitTextSend')).toEqual([]);
  });
});
