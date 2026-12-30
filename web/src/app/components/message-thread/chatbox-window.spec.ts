import { Subject } from 'rxjs';
import type { MessagePageResult } from '../../lib/chat-box/cb-source';
import { HttpItemSource } from './http-item-source';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ForegroundPresentation } from '../../services/foreground-presentation.service';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { playgroundConfig } from '../../../playground/playground.config';
import { showcaseProviders } from '../../../playground/showcase-providers';
import { ShowcaseRuntime } from '../../../playground/showcase-runtime';
import { thread } from '../../../playground/fixtures';
import { directShowcaseMessages } from '../../../playground/showcase-fixtures';
import { GlobalDialogController } from '../../services/dialog-controller';
import { ChatboxComponent } from './chatbox.component';
import { ComposerActivation } from './composer-activation';

function setup(readSeq: number | null, historyLength?: number, message = directShowcaseMessages[0], beforeBind?: (host: ChatboxComponent) => void) {
  const focused = signal(true);
  TestBed.configureTestingModule({
    imports: [ChatboxComponent],
    providers: [...playgroundConfig.providers, ...showcaseProviders, GlobalDialogController, ComposerActivation,
      { provide: ForegroundPresentation, useValue: { focused } }],
  });
  const runtime = TestBed.inject(ShowcaseRuntime);
  runtime.reset(thread, Array.from({ length: historyLength ?? 64 }, (_, i) => ({
    ...message, seq: i + 1,
  })).filter(row => row.seq !== 31));
  const older = new Subject<MessagePageResult>();
  const newer = new Subject<MessagePageResult>();
  if (historyLength === undefined) {
    vi.spyOn(HttpItemSource.prototype, 'requestOlder').mockReturnValue(older);
    vi.spyOn(HttpItemSource.prototype, 'requestNewer').mockReturnValue(newer);
  }
  const fixture = TestBed.createComponent(ChatboxComponent);
  const host = fixture.componentInstance;
  const root: HTMLElement = fixture.nativeElement;
  root.style.height = '400px';
  fixture.detectChanges();
  beforeBind?.(host);
  host.bind({ kind: 'chat', threadId: thread.threadId, readSeq });
  host.activate();
  const viewport = root.querySelector<HTMLElement>('.msg-viewport')!;
  return { fixture, host, viewport, older, newer, focused };
}

afterEach(() => vi.restoreAllMocks());

describe('mounted conversation window', () => {
  it('only signals the current prepared frame without activating it', async () => {
    const { host } = setup(1, 1);
    host.deactivate();
    const cancelled = new AbortController();
    const stale = vi.fn();
    host.prepareFrame(cancelled.signal, stale);
    cancelled.abort();
    const ready = vi.fn();
    host.prepareFrame(new AbortController().signal, ready);
    expect(ready).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
    expect(stale).not.toHaveBeenCalled();
    expect(host.show()).toBe(false);
    expect(host.idle()).toBe(false);
    expect(host.active()).toBe(false);
  });

  it('resumes a loaded window while hidden and inactive', async () => {
    const { host } = setup(64, undefined, undefined, component => {
      expect(component.show()).toBe(false);
      expect(component.idle()).toBe(true);
    });
    host.deactivate();
    expect(host.show()).toBe(true);
    expect(host.idle()).toBe(false);
    host.setPresentation(false, true);
    await vi.waitFor(() => expect(host['windowOperation']?.result).toBeDefined());
    expect(host.entries()).toEqual([]);
    host.setPresentation(false, false);
    expect(host.active()).toBe(false);
    expect(host.entries().length).toBeGreaterThan(0);
    expect(host['followEligible']()).toBe(false);
    host.activate();
    expect(host.show()).toBe(true);
    expect(host.idle()).toBe(false);
  });

  it('shows the placeholder during selection until all composer avoidance ends', () => {
    const { host, fixture } = setup(1, 1);
    const composer = TestBed.inject(ComposerActivation);
    const bounds = new DOMRect(0, 0, 400, 400);
    composer.setWorkspaceVisible(true);
    const placeholder = () => {
      fixture.detectChanges();
      return fixture.nativeElement.querySelector('.msg-composer-placeholder');
    };
    expect(placeholder()).toBeNull();
    host.selectionMode.set(true);
    expect(placeholder()).not.toBeNull();
    composer.setWorkspaceGeometry(bounds, false);
    host.exitSelectionMode();
    expect(placeholder()).not.toBeNull();
    composer.setWorkspaceGeometry(bounds, true);
    expect(placeholder()).toBeNull();
  });

  it('pages through a long history in both directions without duplicates after trim', async () => {
    const { host, viewport } = setup(130, 260);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const seqs = () => host.entries().flatMap(row => row.kind === 'message' ? [row.message.seq] : []);
    for (const older of [true, false]) {
      const edge = () => older ? seqs()[0] : seqs().at(-1);
      const target = older ? 1 : 260;
      for (let page = 0; page < 18 && edge() !== target; page++) {
        const before = edge();
        viewport.scrollTop = older ? 0 : viewport.scrollHeight;
        host.onViewportScroll();
        host.onViewportScrollEnd();
        await vi.waitFor(() => expect(edge()).not.toBe(before), { timeout: 2000 });
        const mounted = seqs();
        expect(mounted).toEqual([...new Set(mounted)].sort((a, b) => a - b));
        expect(mounted.length).toBeLessThan(130);
      }
      expect(edge()).toBe(target);
    }
  }, 20000);

  it('shows the shared selector and toggles ordinary text rows only in selection mode', async () => {
    const { host, fixture, viewport } = setup(0, 3, directShowcaseMessages[1]);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const card = viewport.querySelector<HTMLElement>('app-msg-text-row')!;
    const bubble = card.querySelector<HTMLElement>('.msg-bubble')!;
    bubble.click();
    expect(host.selectionMode()).toBe(false);
    host.toggleSelection([2]);
    fixture.detectChanges();
    expect(card.classList.contains('cb-message--selection-mode')).toBe(true);
    expect(getComputedStyle(card.querySelector('.msg-row')!, '::before').borderRadius).toBe('50%');
    bubble.click();
    fixture.detectChanges();
    expect(host.selectedMessageIds()).toEqual(new Set([2, 1]));
    expect(card.classList.contains('cb-message--selected')).toBe(true);
    bubble.click();
    fixture.detectChanges();
    expect(host.selectedMessageIds()).toEqual(new Set([2]));
    expect(card.classList.contains('cb-message--selected')).toBe(false);
    host.exitSelectionMode();
    fixture.detectChanges();
    expect(card.classList.contains('cb-message--selection-mode')).toBe(false);
  });

  it('splits a mounted album at the read boundary and rejoins it when fully read', async () => {
    const { host } = setup(64);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const images = host['buildEntries']([1, 2, 3, 4].map(seq => ({
      ...directShowcaseMessages[0], seq, contentType: 'IMAGE' as const, content: null, quoteTarget: undefined,
    })));
    const project = (rows: typeof images, seq: number) => {
      host['pending'].enqueue({ kind: 'unread', seq });
      return host['stageWindow'](rows, true, host['pending'].capture(new Set(['ordinary'])), null).entries;
    };
    const joined = project(images, 4);
    expect(joined.map(row => row.kind)).toEqual(['date', 'album']);
    const split = project(joined, 2);
    expect(split.map(row => row.kind)).toEqual(['date', 'album', 'unread', 'album']);
    expect(split.flatMap(row => row.kind === 'album' ? [row.messages.map(m => m.seq)] : [])).toEqual([[1, 2], [3, 4]]);
    const restored = project(split, 4);
    expect(restored.map(row => row.kind)).toEqual(['date', 'album']);
    expect(restored[1].renderId).toBe(joined[1].renderId);
  });

  it('projects edge gaps as spinners without reclassifying interior cache misses or creating activity', async () => {
    const { host } = setup(64);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const local = (left: number, right: number) => ({ kind: 'localGap' as const, left, right });
    const message = (seq: number) => ({
      ...directShowcaseMessages[0], seq, contentType: 'IMAGE' as const, content: null, quoteTarget: undefined,
    });
    const result = host['transformWindow']({
      older: [local(0, 2), message(3), local(3, 4), local(4, 5)],
      newer: [{ kind: 'serverGap', left: 5, right: 6, state: 'SERVER_PENDING' }, message(7), local(7, 10)],
      hasOld: false, hasNew: false,
    }, { kind: 'latest' }, host['pending'].capture(new Set(['ordinary'])));
    expect(result.entries[0]).toMatchObject({ kind: 'spinner', direction: 'older', cursor: 3 });
    expect(result.entries.at(-1)).toMatchObject({ kind: 'spinner', direction: 'newer', cursor: 7 });
    expect(result.entries.flatMap(row => row.kind === 'gap' ? [row.data] : [])).toEqual([
      local(3, 5), { kind: 'serverGap', left: 5, right: 6, state: 'SERVER_PENDING' },
    ]);
    expect(result.entries.some(row => row.kind === 'activity')).toBe(false);
  });

  it('retains exact heads received during loading and unsubscribes on destroy', async () => {
    const { host } = setup(64);
    const runtime = TestBed.inject(ShowcaseRuntime);
    const facts = [65, 68].map(seq => ({ seq, author: { account: `peer${seq}`, namespaceId: 0 } }));
    for (const fact of facts) runtime.historyHead$.next({ threadId: thread.threadId, ...fact });
    expect(host['pending'].latest).toEqual(facts);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    expect(host.entries().at(-1)).toMatchObject({ kind: 'activity', start: 68, end: 64, facts });
    host.destroy();
    expect(runtime.historyHead$.observed).toBe(false);
  });

  it('keeps the two-sided activity outside sender groups while the last sender changes', async () => {
    const request = vi.spyOn(HttpItemSource.prototype, 'requestActivity').mockImplementation(() => new Promise<never>(() => {}));
    const { host, viewport } = setup(64);
    const runtime = TestBed.inject(ShowcaseRuntime);
    const self = host['presentationContext']().account!;
    for (const [seq, account] of [[65, 'peer65'], [66, self]] as const) {
      runtime.historyHead$.next({ threadId: thread.threadId, seq, author: { account, namespaceId: 0 } });
    }
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const activity = viewport.querySelector('app-activity-entry')!;
    expect(activity.closest('app-message-group')).toBeNull();
    expect(activity.querySelectorAll('.dots i')).toHaveLength(6);
    const openPanel = vi.spyOn(host, 'openUploadDetails').mockImplementation(() => {});
    activity.querySelector<HTMLButtonElement>('.tail-self button.dots')!.click();
    expect(openPanel).toHaveBeenCalledOnce();
    expect(getComputedStyle(activity.querySelector('.tail-avatar-slot')!).position).toBe('static');
    const last = host.entries().at(-2)!;
    expect(last.kind).toBe('message');
    host.enqueueChange({ kind: 'entry', change: { kind: 'remove', renderId: last.renderId } });
    host['checkChanges']();
    expect(host.entries().at(-2)?.renderId).not.toBe(last.renderId);
    expect(viewport.querySelector('app-activity-entry')).toBe(activity);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps task status local until a sequence advances past the rendered tail', async () => {
    const request = vi.spyOn(HttpItemSource.prototype, 'requestActivity')
      .mockImplementation(() => new Promise<never>(() => {}));
    const published = signal(64);
    const { host, fixture } = setup(64, undefined, undefined, component => {
      const tasks = component['sendingTasks'];
      const initial = tasks.forThread(thread.threadId);
      vi.spyOn(tasks, 'forThread').mockImplementation(() => ({
        ...initial, failedCount: 1, publishedSeq: published(),
      }));
    });
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    fixture.detectChanges();
    expect(request).not.toHaveBeenCalled();
    published.set(65);
    fixture.detectChanges();
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(request.mock.calls[0][0]).toMatchObject({ start: 65, end: 64 });
  });

  it('opens a finite publication request without inventing a conversation author', async () => {
    const { host } = setup(64, undefined, undefined, component => {
      const tasks = component['sendingTasks'];
      const initial = tasks.forThread(thread.threadId);
      vi.spyOn(tasks, 'forThread').mockReturnValue({ ...initial, publishedSeq: 66 });
    });
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    expect(host.entries().at(-1)).toMatchObject({ kind: 'activity', start: 66, end: 64, facts: [], self: { visible: true } });
  });
  it.each([
    [null, 1],
    [0, 1],
    [2, 3],
    [30, 32],
    [31, 32],
    [64, null],
  ] as const)('renders a divider only before the first message after readSeq %s', async (seq, next) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { host, viewport } = setup(seq);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    expect(host.initialLoadFailed()).toBe(false);
    expect(host.lifecycle.binding?.initialReadSeq).toBe(seq ?? 0);
    expect(warn.mock.calls.filter(([text]) => String(text).includes('Missing conversation readSeq')))
      .toHaveLength(seq === null ? 1 : 0);
    const entries = host.entries();
    expect(entries.filter(entry => entry.kind === 'unread')).toHaveLength(next === null ? 0 : 1);
    expect(viewport.querySelectorAll('.cb-unread-divider')).toHaveLength(next === null ? 0 : 1);
    if (next !== null) {
      const index = entries.findIndex(entry => entry.kind === 'unread');
      if (next === 1) {
        expect(entries[index + 1].kind).toBe('date');
        const divider = viewport.querySelector('.cb-unread-divider')!;
        const date = viewport.querySelector('.msg-entry-date')!;
        expect(divider.compareDocumentPosition(date) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
      expect(entries[index + (next === 1 ? 2 : 1)]).toMatchObject({ kind: 'message', message: { seq: next } });
    }
  });

  it('applies pending changes before measuring the initial window without an anchor', async () => {
    const { host, viewport } = setup(null);
    host.requestPadding({ side: 'top', deltaPx: 37 });
    host.enqueueChange({ kind: 'unread', seq: 2 });
    const anchor = vi.spyOn(host as any, 'captureAnchor');
    const measure = host['motionGeometry'].bind(host);
    const heights: number[] = [];
    vi.spyOn(host as any, 'motionGeometry').mockImplementation(() => {
      heights.push(viewport.querySelector<HTMLElement>('.msg-content > :first-child')!.offsetHeight);
      return measure();
    });
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    expect(heights[0]).toBe(37);
    expect(host['unreadSeq']).toBe(2);
    expect(host['pending'].unread).toBeUndefined();
    expect(anchor).not.toHaveBeenCalled();
    expect(host['overscroll']).toBe(0);
  });

  it('keeps the visible anchor and applied padding without consuming changes during trim', async () => {
    const { host, viewport } = setup(31);
    host.requestPadding({ side: 'top', deltaPx: 37 });
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const padding = host['padding'];
    const applied = padding.current;
    const container = viewport.querySelector<HTMLElement>('.msg-entries')!;
    viewport.style.height = '120px';
    viewport.style.flex = 'none';
    const before = host.entries();
    viewport.scrollTop = Math.floor(viewport.scrollHeight / 2);
    const anchor = host['captureAnchor']()!;
    const row = container.querySelector<HTMLElement>(`[data-render-id="${anchor.renderId}"]`)!;
    const midpoint = viewport.scrollTop + viewport.clientHeight / 2;
    expect(row.offsetTop).toBeLessThanOrEqual(midpoint);
    expect(row.offsetTop + row.offsetHeight).toBeGreaterThan(midpoint);
    const top = row.offsetTop - viewport.scrollTop;
    host.requestPadding({ side: 'bottom', deltaPx: 19 });
    host.enqueueChange({ kind: 'unread', seq: 5 });
    host.markTrimNeeded();
    host['checkTrim']();
    expect(host.entries().length).toBeLessThan(before.length);
    expect(row.isConnected).toBe(true);
    expect(row.offsetTop - viewport.scrollTop).toBe(top);
    expect(host['pending'].unread?.seq).toBe(5);
    expect(padding.hasPending).toBe(true);
    expect(padding.current).toBe(applied);
    expect((container.previousElementSibling as HTMLElement).offsetHeight).toBe(applied.top);
    expect((container.nextElementSibling as HTMLElement).offsetHeight).toBe(applied.bottom);
  });

  it('keeps a regenerated divider on its original side of the anchor', async () => {
    const { host } = setup(31);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const rows = host.entries();
    const at = rows.findIndex(row => row.kind === 'unread');
    expect(at).toBeGreaterThan(0);
    const divider = rows[at];
    const next = rows[at + 1];
    const batch = host['pending'].capture(new Set(['ordinary']));
    expect(host['transform'](batch, divider.renderId).firstRight).toBe(divider.renderId);
    expect(host['transform'](batch, next.renderId).firstRight).toBe(next.renderId);
    const date = rows.find(row => row.kind === 'date')!;
    expect(host['transform'](batch, date.renderId).firstRight).toBe(date.renderId);
  });

  it('positions the first surviving right row at the deleted midpoint edge', async () => {
    const { host, viewport } = setup(31);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const container = viewport.querySelector<HTMLElement>('.msg-entries')!;
    const messages = host.entries().filter(entry => entry.kind === 'message');
    const middle = messages[10];
    const row = container.querySelector<HTMLElement>(`[data-render-id="${middle.renderId}"]`)!;
    viewport.scrollTop = row.offsetTop + 1 - Math.floor(viewport.clientHeight / 2);
    const top = row.offsetTop - viewport.scrollTop;
    expect(host['captureAnchor']()?.renderId).toBe(middle.renderId);
    for (const entry of [messages[3], middle]) {
      host.enqueueChange({ kind: 'entry', change: { kind: 'remove', renderId: entry.renderId } });
    }
    host['checkChanges']();
    const right = container.querySelector<HTMLElement>(`[data-render-id="${messages[11].renderId}"]`)!;
    expect(row.isConnected).toBe(false);
    expect(right.offsetTop - viewport.scrollTop).toBe(top);
  });

  it.each([0, 30, 31])('reloads the original read coordinate %s even with a mounted divider', async seq => {
    const { host } = setup(seq);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const load = vi.spyOn(HttpItemSource.prototype, 'loadWindow');
    const previous = host.entries();
    host.scrollToUnread();
    expect(load).toHaveBeenCalledExactlyOnceWith(
      seq === 0 ? { kind: 'start', count: 40 } : { kind: 'around', messageId: seq, olderCount: 20, newerCount: 20 },
      host.lifecycle.binding!.signal,
    );
    await vi.waitFor(() => expect(host.entries()).not.toBe(previous));
    expect(host.entries().some(row => row.kind === 'unread')).toBe(true);
  });

  it('centers the lower edge of the last read message on initial render', async () => {
    const { host, viewport } = setup(32);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const index = host.entries().findIndex(entry => entry.kind === 'message' && entry.message.seq === 32);
    const row = viewport.querySelector<HTMLElement>(`[data-entry-index="${index}"]`)!;
    expect(viewport.scrollTop).toBe(Math.round(row.offsetTop + row.offsetHeight - viewport.clientHeight / 2));
  });

  it('smoothly centers the lower edge on reopen and the upper edge on search', async () => {
    const { host, viewport } = setup(32);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const travel = vi.spyOn(host['player'], 'travel');
    const load = vi.spyOn(HttpItemSource.prototype, 'loadWindow');
    host.reopen(35);
    host.finishAnimation();
    const index = host.entries().findIndex(e => e.kind === 'message' && e.message.seq === 35);
    const row = viewport.querySelector<HTMLElement>(`[data-entry-index="${index}"]`)!;
    expect(viewport.scrollTop).toBe(Math.round(row.offsetTop + row.offsetHeight - viewport.clientHeight / 2));
    host.onSearchJump(35);
    host.finishAnimation();
    expect(viewport.scrollTop).toBe(Math.round(row.offsetTop - viewport.clientHeight / 2));
    expect(travel).toHaveBeenCalledTimes(2);
    expect(load).not.toHaveBeenCalled();
  });

  it('positions an unmounted message directly when replacing the window', async () => {
    const { host, viewport } = setup(null);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const target = () => host.entries().findIndex(row => row.kind === 'message' && row.message.seq === 52);
    expect(target()).toBe(-1);
    const travel = vi.spyOn(host['player'], 'travel');
    host.jumpTo({ kind: 'local', seq: 52 }, 'top');
    await vi.waitFor(() => expect(target()).toBeGreaterThanOrEqual(0));
    const row = viewport.querySelectorAll<HTMLElement>('.msg-entry')[target()];
    expect(viewport.scrollTop).toBe(Math.round(row.offsetTop - viewport.clientHeight / 2));
    expect(host['overscroll']).toBe(0);
    expect(travel).not.toHaveBeenCalled();
  });

  it.each([52, 80])('mounts a skeleton only for a jump into unknown coverage at %i', async seq => {
    const { host, fixture } = setup(null);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    vi.spyOn(ShowcaseRuntime.prototype, 'getMessageRanges').mockResolvedValue([
      { threadId: thread.threadId, left: 0, right: 50, state: 'LOCAL_COVERED' },
      { threadId: thread.threadId, left: 52, right: 64, state: 'LOCAL_COVERED' },
    ]);
    const query = vi.spyOn(HttpItemSource.prototype, 'queryWindow').mockImplementation(() => new Promise<never>(() => {}));
    host.onSearchJump(seq);
    await vi.waitFor(() => expect(query).toHaveBeenCalledOnce());
    expect(fixture.nativeElement.querySelector('app-message-window-skeleton')).toBeTruthy();
    const signal = query.mock.calls[0][1];
    host.onSearchJump(53);
    await vi.waitFor(() => expect(host.windowJumpState()).toBe('idle'));
    expect(host.entries().some(row => row.kind === 'message' && row.message.seq === 53)).toBe(true);
    expect(query).toHaveBeenCalledOnce();
    expect(signal.aborted).toBe(true);
  });

  it('reports a covered missing target without a window query', async () => {
    const { host } = setup(64);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const query = vi.spyOn(HttpItemSource.prototype, 'queryWindow');
    host.onSearchJump(31);
    await vi.waitFor(() => expect(host.windowJumpState()).toBe('missing'));
    expect(query).not.toHaveBeenCalled();
    host.returnToLatest();
    expect(host.windowJumpState()).toBe('idle');
  });

  it('retains the bottom pin and lifts history by keyboard and composer deltas', async () => {
    const { host, viewport, focused } = setup(64);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    viewport.scrollTop = viewport.scrollHeight;
    host.onViewportScroll();
    host.onViewportScrollEnd();
    expect(host.atBottom()).toBe(true);
    host.deactivate();
    focused.set(false);
    expect(host['pinToBottom']()).toBe(false);
    focused.set(true);
    expect(host['pinToBottom']()).toBe(true);
    host.setPresentation(true, true);
    expect(host['pinToBottom']()).toBe(false);
    host.setPresentation(true, false);
    expect(host['pinToBottom']()).toBe(true);
    host.finishAnimation();
    const before = viewport.scrollTop;
    const resize = (deltaPx: number) => {
      host.requestPadding({ side: 'bottom', deltaPx });
      host['checkPadding']();
    };
    resize(298);
    expect(viewport.scrollTop).toBe(before + 298);
    resize(-298);
    expect(viewport.scrollTop).toBe(before);
    viewport.scrollTop = before - 100;
    host.onViewportScroll();
    host.onViewportScrollEnd();
    const composer = host.currentComposerHeight();
    host.enqueueChange({ kind: 'composer-height', heightPx: composer + 40 });
    resize(298);
    expect(viewport.scrollTop).toBe(before - 100 + 338);
    expect(host.atBottom()).toBe(false);
    host.enqueueChange({ kind: 'composer-height', heightPx: composer });
    resize(-298);
    expect(viewport.scrollTop).toBe(before - 100);
  });

  it('completes a latest-window reload at the bottom without travel', async () => {
    const { host, viewport } = setup(null);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const travel = vi.spyOn(host['player'], 'travel');
    const complete = vi.fn();
    host.scrollToBottom(complete);
    await vi.waitFor(() => expect(complete).toHaveBeenCalledWith({ status: 'completed' }));
    expect(complete).toHaveBeenCalledTimes(1);
    expect(viewport.scrollTop).toBe(viewport.scrollHeight - viewport.clientHeight);
    expect(host['overscroll']).toBe(0);
    expect(travel).not.toHaveBeenCalled();
  });

  it('truncates multi-screen in-window scrollToBottom and scrollToMessage before spring travel', async () => {
    const { host, viewport } = setup(40, 40);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    viewport.style.height = '120px';
    viewport.style.flex = 'none';
    const maxScroll = viewport.scrollHeight - viewport.clientHeight;
    expect(maxScroll).toBeGreaterThan(2.5 * viewport.clientHeight);
    expect(host['noNewer']).toBe(true);

    viewport.scrollTop = 0;

    const travel = vi.spyOn(host['player'], 'travel');
    const completeBottom = vi.fn();
    host.scrollToBottom(completeBottom);
    const expectedReveal = 1.5 * viewport.clientHeight;
    expect(travel).toHaveBeenCalledOnce();
    expect(travel.mock.calls[0][0]).toBeCloseTo(expectedReveal);
    host.finishAnimation();
    expect(completeBottom).toHaveBeenCalledWith({ status: 'completed' });
    expect(viewport.scrollTop).toBe(maxScroll);

    travel.mockClear();
    const firstMsg = host.entries().find(row => row.kind === 'message')!;
    expect(firstMsg.kind).toBe('message');
    const completeTop = vi.fn();
    host.scrollToMessage(firstMsg.kind === 'message' ? firstMsg.message.seq : 1, 'top', completeTop);
    expect(travel).toHaveBeenCalledOnce();
    expect(Math.abs(travel.mock.calls[0][0])).toBeCloseTo(expectedReveal);
    host.finishAnimation();
    expect(completeTop).toHaveBeenCalledWith({ status: 'completed' });
  });

  it.each([null, 0, 31])('opens a short chat again without staging it below the viewport (read %s)', async readSeq => {
    const { host, fixture, viewport } = setup(readSeq);
    fixture.nativeElement.style.height = '10000px';
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    expect(viewport.scrollHeight).toBe(viewport.clientHeight);
    host.deactivate();
    host.activate();
    const travel = vi.spyOn(host['player'], 'travel');
    const previous = host.entries();
    host.reopen(readSeq);
    await vi.waitFor(() => expect(host['windowOperation']).toBeUndefined());
    expect(host.entries()).not.toBe(previous);
    expect(travel).not.toHaveBeenCalled();
    expect(host['overscroll']).toBe(0);
    expect(host['pending'].unread).toBeUndefined();
  });

  it('returns captured and newer heads to PendingChanges when catch-up needs paging', async () => {
    const request = vi.spyOn(HttpItemSource.prototype, 'requestActivity')
      .mockImplementation(() => new Promise<never>(() => {}));
    const { host } = setup(64);
    const notices = [90, 91].map(seq => ({ seq, author: { namespaceId: 0, account: `peer${seq}` } }));
    host.enqueueChange({ kind: 'latest-seq', notification: notices[0] });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    const [snapshot] = request.mock.calls[0];
    host.enqueueChange({ kind: 'latest-seq', notification: notices[1] });
    host.enqueueChange({ kind: 'activity-result', change: {
      kind: 'activity-result', request: snapshot, items: [], coveredAfter: 80, hasMore: true,
    } });
    host['checkChanges']();
    const spinner = host.entries().at(-1)!;
    expect(spinner).toMatchObject({ kind: 'spinner', direction: 'newer', cursor: 64 });
    expect(spinner).not.toHaveProperty('activity');
    expect(host['pending'].latest).toEqual(notices);
    expect(host.entries().some(row => row.kind === 'activity')).toBe(false);
  });

  it('defers latest facts outside the paging spinner until the final page', async () => {
    const { host, newer, fixture } = setup(0);
    await vi.waitFor(() => expect(newer.observed).toBe(true));
    const tail = host.entries().at(-1)!;
    expect(tail.kind).toBe('spinner');
    const notice = { seq: 70, author: { namespaceId: 0, account: 'Maya' } };
    host.enqueueChange({ kind: 'latest-seq', notification: notice });
    host['checkChanges']();
    expect(host['pending'].latest).toEqual([notice]);
    expect(host.entries().at(-1)).toBe(tail);
    expect(tail).not.toHaveProperty('activity');
    expect(host.entries().some(row => row.kind === 'activity')).toBe(false);
    fixture.nativeElement.style.height = '10000px';
    newer.next({ kind: 'items', items: [], hasMore: false });
    await vi.waitFor(() => expect(host.entries().at(-1)).toMatchObject({ kind: 'activity', facts: [notice] }));
    expect(host['pending'].latest).toEqual([]);
  });

  it('consumes a short-window bottom result on idle exit without any scroll event', async () => {
    const { host, viewport, newer, fixture } = setup(null);
    await vi.waitFor(() => expect(newer.observed).toBe(true));
    host.deactivate();
    host.setPresentation(true, true);
    fixture.nativeElement.style.height = '10000px';
    expect(viewport.scrollHeight).toBe(viewport.clientHeight);
    newer.next({ kind: 'items', items: [], hasMore: false });
    expect(host.entries().at(-1)?.kind).toBe('spinner');
    host.setPresentation(true, false);
    expect(host.entries().at(-1)?.kind).not.toBe('spinner');
  });

  it('rechecks only the arriving edge after scrollend, with no ordinary admission', async () => {
    const { host, viewport, older, newer } = setup(31);
    await vi.waitFor(() => expect(older.observed && newer.observed).toBe(true));
    expect(viewport.clientHeight).toBeGreaterThan(0);
    expect(viewport.scrollHeight).toBeGreaterThan(2 * viewport.clientHeight);
    host.onViewportScrollEnd();
    const message = host.entries().find(entry => entry.kind === 'message')!;
    host.enqueueChange({ kind: 'entry', change: { kind: 'remove', renderId: message.renderId } });
    newer.next({ kind: 'items', items: [], hasMore: false });
    expect(host.entries().some(entry => entry.kind === 'spinner' && entry.direction === 'newer')).toBe(true);
    older.next({ kind: 'items', items: [], hasMore: false });
    expect(host.entries().some(entry => entry.kind === 'spinner' && entry.direction === 'older')).toBe(false);
    expect(host.entries().some(entry => entry.renderId === message.renderId)).toBe(true);
    await vi.waitFor(() => expect(host.entries().some(entry => entry.renderId === message.renderId)).toBe(false));
  });

  it.each([null, 31])('positions at zero for an absent read boundary %s', async readSeq => {
    const { host, viewport } = setup(readSeq);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    expect(host.initialLoadFailed()).toBe(false);
    expect(viewport.scrollTop).toBe(0);
    expect(host.entries().some(entry => entry.kind === 'message')).toBe(true);
  });

  it('renders the cached interval with paging entries instead of waiting for missing pages', async () => {
    vi.spyOn(ShowcaseRuntime.prototype, 'getMessageRanges').mockResolvedValue([
      { threadId: thread.threadId, left: 28, right: 33, state: 'LOCAL_COVERED' },
    ]);
    const { host } = setup(30);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    expect(host.initialLoadFailed()).toBe(false);
    expect(host.entries()[0]).toMatchObject({ kind: 'spinner', direction: 'older', cursor: 29 });
    expect(host.entries().at(-1)).toMatchObject({ kind: 'spinner', direction: 'newer', cursor: 33 });
    expect(host.entries().some(entry => entry.kind === 'message' && entry.message.seq === 30)).toBe(true);
    expect(host.windowOverlayOccludesHistory()).toBe(false);
  });

  it.each([[4, false], [5, true]] as const)('compares the read boundary %i with the local cache end before showing a skeleton', async (seq, skeleton) => {
    const query = vi.spyOn(HttpItemSource.prototype, 'queryWindow').mockImplementation(() => new Promise<never>(() => {}));
    const { host, fixture } = setup(seq, 4);
    await vi.waitFor(() => expect(host.initialLoading() && !host.showWindowSkeleton()).toBe(false));
    fixture.detectChanges();
    expect(query).toHaveBeenCalledTimes(skeleton ? 1 : 0);
    expect(host.showWindowSkeleton()).toBe(skeleton);
    expect(host.windowOverlayOccludesHistory()).toBe(skeleton);
  });

  it('cancels a mounted skeleton on replacement and ignores late delivery', async () => {
    let finish!: () => void;
    const query = vi.spyOn(HttpItemSource.prototype, 'queryWindow').mockImplementation(() =>
      new Promise(resolve => {
        finish = () => resolve({ older: [], newer: [], hasOld: false, hasNew: false });
      }),
    );
    const { host, fixture } = setup(5, 4);
    await vi.waitFor(() => expect(query).toHaveBeenCalledOnce());
    expect(fixture.nativeElement.querySelector('app-message-window-skeleton')).toBeTruthy();
    const signal = query.mock.calls[0][1];
    host.reopen(4);
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const entries = host.entries();
    expect(entries.some(row => row.kind === 'message')).toBe(true);
    finish();
    await fixture.whenStable();
    expect(host.entries()).toBe(entries);
    expect(host.showWindowSkeleton()).toBe(false);
  });

  it('retries a failed skeleton request through a fresh mount', async () => {
    const query = vi.spyOn(HttpItemSource.prototype, 'queryWindow')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ older: [], newer: [], hasOld: false, hasNew: false });
    const { host } = setup(5, 4);
    await vi.waitFor(() => expect(host.initialLoadFailed()).toBe(true));
    expect(host.showWindowSkeleton()).toBe(false);
    host.retryInitialLoad();
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    expect(query).toHaveBeenCalledTimes(2);
    expect(host.initialLoadFailed()).toBe(false);
    expect(host.showWindowSkeleton()).toBe(false);
  });

  it('commits composer bottom reserve without hiding content while reading local history', async () => {
    let resolveWindow!: (value: { older: never[]; newer: never[]; hasOld: boolean; hasNew: boolean }) => void;
    vi.spyOn(HttpItemSource.prototype, 'loadWindow').mockImplementation(
      () => new Promise(resolve => { resolveWindow = resolve; }),
    );
    const { host, fixture, viewport } = setup(null, 4);
    expect(host.initialLoading()).toBe(true);
    expect(host.showWindowSkeleton()).toBe(false);

    expect(host.currentComposerHeight()).toBe(64);
    expect(host['padding'].current.bottom).toBe(64);
    expect(host['bottomPaddingRef']()!.nativeElement.style.height).toBe('64px');
    const schedule = vi.spyOn(host['changeSchedule']!, 'request');
    host.enqueueChange({ kind: 'composer-height', heightPx: 64 });
    expect(schedule).not.toHaveBeenCalled();
    expect(host['pending'].targetComposerHeight).toBeUndefined();
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    const container = root.querySelector<HTMLElement>('.msg-container')!;
    const content = viewport.querySelector<HTMLElement>('.msg-content')!;
    expect(host.currentComposerHeight()).toBe(64);
    expect(container.style.getPropertyValue('--soms-content-bottom-reserve')).toBe('64px');
    expect(content.style.visibility).toBe('');

    resolveWindow({ older: [], newer: [], hasOld: false, hasNew: false });
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    fixture.detectChanges();
    expect(host.showWindowSkeleton()).toBe(false);
    expect(content.style.visibility).toBe('');
  });
});
