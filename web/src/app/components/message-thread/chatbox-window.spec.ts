import { Subject } from 'rxjs';
import type { MessagePageResult } from '../../lib/chat-box/cb-source';
import { HttpItemSource } from './http-item-source';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { playgroundConfig } from '../../../playground/playground.config';
import { showcaseProviders } from '../../../playground/showcase-providers';
import { ShowcaseRuntime } from '../../../playground/showcase-runtime';
import { thread } from '../../../playground/fixtures';
import { directShowcaseMessages } from '../../../playground/showcase-fixtures';
import { GlobalDialogController } from '../../services/dialog-controller';
import { ChatboxComponent } from './chatbox.component';

function setup(readSeq: number | null) {
  TestBed.configureTestingModule({
    imports: [ChatboxComponent],
    providers: [...playgroundConfig.providers, ...showcaseProviders, GlobalDialogController],
  });
  const runtime = TestBed.inject(ShowcaseRuntime);
  runtime.reset(thread, Array.from({ length: 64 }, (_, i) => ({
    ...directShowcaseMessages[0], seq: i + 1,
  })).filter(row => row.seq !== 31));
  const older = new Subject<MessagePageResult>();
  const newer = new Subject<MessagePageResult>();
  vi.spyOn(HttpItemSource.prototype, 'requestOlder').mockReturnValue(older);
  vi.spyOn(HttpItemSource.prototype, 'requestNewer').mockReturnValue(newer);
  const fixture = TestBed.createComponent(ChatboxComponent);
  const host = fixture.componentInstance;
  const root: HTMLElement = fixture.nativeElement;
  root.style.height = '400px';
  fixture.detectChanges();
  host.bind({ kind: 'chat', threadId: thread.threadId, readSeq });
  host.activate();
  const viewport = root.querySelector<HTMLElement>('.msg-viewport')!;
  return { fixture, host, viewport, older, newer };
}

afterEach(() => vi.restoreAllMocks());

describe('mounted conversation window', () => {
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

  it('positions an unmounted message directly when replacing the window', async () => {
    const { host, viewport } = setup(null);
    await vi.waitFor(() => expect(host.initialLoading()).toBe(false));
    const target = () => host.entries().findIndex(row => row.kind === 'message' && row.message.seq === 52);
    expect(target()).toBe(-1);
    const travel = vi.spyOn(host['player'], 'travel');
    host.jumpTo({ kind: 'local', seq: 52 });
    await vi.waitFor(() => expect(target()).toBeGreaterThanOrEqual(0));
    const row = viewport.querySelectorAll<HTMLElement>('.msg-entry')[target()];
    expect(viewport.scrollTop).toBe(Math.round(row.offsetTop - viewport.clientHeight / 2));
    expect(host['overscroll']).toBe(0);
    expect(travel).not.toHaveBeenCalled();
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

  it('consumes a short-window bottom result on activation without any scroll event', async () => {
    const { host, viewport, newer, fixture } = setup(null);
    await vi.waitFor(() => expect(newer.observed).toBe(true));
    host.deactivate();
    fixture.nativeElement.style.height = '10000px';
    expect(viewport.scrollHeight).toBe(viewport.clientHeight);
    newer.next({ kind: 'items', items: [], hasMore: false });
    expect(host.entries().at(-1)?.kind).toBe('spinner');
    host.activate();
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
});
