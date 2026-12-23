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
