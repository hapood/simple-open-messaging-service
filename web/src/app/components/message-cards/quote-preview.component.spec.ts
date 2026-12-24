import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type {
  MessageEntry,
  QuotePreviewChange,
  QuotePreviewData,
} from '../../lib/chat-box/chatbox-entry.contract';
import { PLATFORM } from '../../services/platform-bridge';
import { SessionStateService } from '../../services/session-state.service';
import { parseSourceMessage } from '../message-thread/source-message';
import type { MessageTombs } from './message-entry.directive';
import { QuotePreviewComponent } from './quote-preview.component';

const target = { kind: 'origin', namespaceId: 8, originSeq: 17 } as const;
function text(seq: number) {
  return parseSourceMessage({
    seq,
    threadId: 7,
    namespaceId: 0,
    publisherNamespaceId: 8,
    originSeq: 17,
    profileNamespaceId: 0,
    profileRev: 1,
    creator: { account: 'ada', namespaceId: 0 },
    contentType: 'PURE_TEXT',
    content: JSON.stringify({
      text: `message ${seq}`,
      quote: { namespaceId: 0, originSeq: 1 },
    }),
    createdAt: 1,
    updatedAt: 1,
    isDeleted: false,
    localState: 'READY',
  });
}
const ready = { kind: 'ready', message: text(3) } as const;
function setup(
  initial: QuotePreviewData,
  anchor: QuotePreviewChange['target'] = target,
) {
  const wakes = new Subject<void>();
  const observeOrigin = vi.fn(() => wakes);
  const tombs = new Subject<MessageTombs>();
  const load =
    vi.fn<
      (
        target: QuotePreviewChange['target'],
        signal: AbortSignal,
      ) => Promise<QuotePreviewData>
    >();
  const binding = new AbortController();
  TestBed.configureTestingModule({
    imports: [
      QuotePreviewComponent,
      TranslocoTestingModule.forRoot({
        langs: {
          en: {
            chat: {
              quoteNotFetched: 'pending',
              messageNotFound: 'missing',
              serverGapPending: 'syncing',
            },
            common: { retry: 'retry' },
          },
        },
        translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
      }),
    ],
    providers: [
      { provide: PLATFORM, useValue: { historyInterval: { observeOrigin } } },
      {
        provide: SessionStateService,
        useValue: { account: () => ({ userId: 42 }) },
      },
    ],
  });
  const fixture = TestBed.createComponent(QuotePreviewComponent);
  const root: HTMLElement = fixture.nativeElement;
  const changes = vi.fn<(change: QuotePreviewChange) => void>();
  const open = vi.fn();
  fixture.componentInstance.previewChange.subscribe(changes);
  fixture.componentInstance.openQuote.subscribe(open);
  fixture.componentRef.setInput('source', { tombs, loadQuotePreview: load });
  fixture.componentRef.setInput('bindingSignal', binding.signal);
  const entry: MessageEntry = {
    kind: 'message',
    renderId: 'row',
    message: { ...text(9), quoteTarget: anchor },
    previewData: initial,
    selections: signal(new Set<number>()),
    view: { isShowHead: false, hasAvatarColumn: false, isGroupStart: true, groupPosition: 'single' },
  };
  fixture.componentRef.setInput('entry', entry);
  const apply = (previewData: QuotePreviewData) => {
    fixture.componentRef.setInput('entry', { ...entry, previewData });
    fixture.detectChanges();
  };
  return {
    fixture,
    root,
    binding,
    changes,
    open,
    tombs,
    load,
    wakes,
    observeOrigin,
    apply,
  };
}

describe('QuotePreviewComponent', () => {
  it('subscribes before fetching, renders only applied data and opens the resolved local seq without following nested quotes', async () => {
    const { fixture, load, changes, root, open, apply, tombs } = setup({
      kind: 'loading',
    });
    load.mockImplementation(async () => {
      expect(tombs.observed).toBe(true);
      return ready;
    });
    fixture.detectChanges();
    await Promise.resolve();
    expect(load).toHaveBeenCalledWith(target, expect.any(AbortSignal));
    expect(changes).toHaveBeenCalledWith({
      kind: 'quote-preview',
      renderId: 'row',
      target,
      previewData: ready,
    });
    expect(root.querySelector('button')).toBeNull();
    expect(root.querySelector<HTMLElement>('[aria-busy="true"]')?.offsetHeight).toBeGreaterThan(0);
    apply(ready);
    expect(root.querySelector('[aria-busy="true"]')).toBeNull();
    expect(root.textContent).toContain('message 3');
    expect(load).toHaveBeenCalledTimes(1);
    const button = root.querySelector('button')!;
    button.click();
    expect(open).toHaveBeenCalledWith(3);
    tombs.next(new Map([[3, 'USER_RETRACTION']]));
    button.click();
    expect(open).toHaveBeenCalledTimes(1);
    expect(changes).toHaveBeenLastCalledWith(
      expect.objectContaining({ previewData: { kind: 'missing' } }),
    );
    apply({ kind: 'missing' });
    expect(root.querySelector('button')).toBeNull();
  });

  it('rejects a tomb delivered before the local alias is known', async () => {
    const { fixture, load, changes, tombs } = setup({ kind: 'loading' });
    load.mockResolvedValue(ready);
    fixture.detectChanges();
    tombs.next(new Map([[3, 'MODERATION_REMOVAL']]));
    await Promise.resolve();
    expect(changes.mock.calls.map(([c]) => c.previewData)).toEqual([
      { kind: 'missing' },
    ]);
  });

  it('cancels a known target immediately and ignores completion after rebinding or abort', async () => {
    const { fixture, load, changes, tombs, apply, binding } = setup(
      { kind: 'loading' },
      { kind: 'local', seq: 3 },
    );
    load.mockResolvedValue(ready);
    fixture.detectChanges();
    tombs.next(new Map([[3, 'USER_RETRACTION']]));
    expect(load.mock.calls[0][1].aborted).toBe(true);
    await Promise.resolve();
    expect(changes.mock.calls.map(([c]) => c.previewData)).toEqual([
      { kind: 'missing' },
    ]);
    changes.mockClear();
    apply({ kind: 'loading' });
    apply({ kind: 'loading' });
    expect(load.mock.calls[1][1].aborted).toBe(true);
    binding.abort();
    await Promise.resolve();
    expect(tombs.observed).toBe(false);
    expect(changes).not.toHaveBeenCalled();
  });

  it('waits for a single registered origin interval and only rereads on wakes while syncing', async () => {
    const { fixture, load, observeOrigin, wakes, changes, apply } = setup({
      kind: 'loading',
    });
    load
      .mockResolvedValueOnce({ kind: 'syncing' })
      .mockResolvedValueOnce({ kind: 'syncing' })
      .mockResolvedValueOnce(ready);
    fixture.detectChanges();
    await Promise.resolve();
    expect(changes.mock.calls[0][0].previewData).toEqual({ kind: 'syncing' });
    apply({ kind: 'syncing' });
    expect(observeOrigin).toHaveBeenCalledWith(
      { threadId: 7, namespaceId: 8, originSeq: 17 },
      expect.any(AbortSignal),
      42,
    );
    expect(load).toHaveBeenCalledTimes(1);
    wakes.next();
    await Promise.resolve();
    fixture.detectChanges();
    expect(changes).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(2);
    wakes.next();
    await Promise.resolve();
    expect(observeOrigin).toHaveBeenCalledTimes(1);
    expect(changes.mock.calls[1][0].previewData).toEqual(ready);
    expect(wakes.observed).toBe(false);
  });

  it('does not open a ready message from a different origin or aborted binding', () => {
    const { fixture, root, binding, apply, open } = setup({
      kind: 'ready',
      message: { ...ready.message, originSeq: 99 },
    });
    fixture.detectChanges();
    expect(root.querySelector('button')).toBeNull();
    apply(ready);
    binding.abort();
    root.querySelector('button')!.click();
    expect(open).not.toHaveBeenCalled();
  });

  it('requests loading on retry and waits for the parent before restarting', async () => {
    const { fixture, load, changes, root, apply } = setup({ kind: 'loading' });
    load
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(ready);
    fixture.detectChanges();
    await Promise.resolve();
    expect(changes.mock.calls[0][0].previewData).toEqual({ kind: 'failed' });
    apply({ kind: 'failed' });
    root.querySelector('button')!.click();
    expect(changes.mock.calls[1][0].previewData).toEqual({ kind: 'loading' });
    expect(load).toHaveBeenCalledTimes(1);
    apply({ kind: 'loading' });
    await Promise.resolve();
    expect(changes.mock.calls[2][0].previewData).toEqual(ready);
  });
});
