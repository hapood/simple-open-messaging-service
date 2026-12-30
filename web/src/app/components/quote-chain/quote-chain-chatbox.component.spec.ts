import { TestBed } from '@angular/core/testing';
import { provideTransloco } from '@jsverse/transloco';
import { Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAGE_SIZE } from '../../lib/chat-box/chatbox-entry.contract';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import {
  ClientStorage,
  type QuoteEvidence,
} from '../../services/client-storage';
import type { Message } from '../../services/model';
import { DIALOG_COMPONENTS } from '../../services/dialog-components';
import { MessageRepository } from '../../services/message-repository.service';
import { MsgService } from '../../services/message.service';
import { PLATFORM } from '../../services/platform-bridge';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { SessionStateService } from '../../services/session-state.service';
import { ToastService } from '../../services/toast.service';
import type { TombCommit } from '../message-thread/source-tombs';
import { ComposerActivation } from '../message-thread/composer-activation';
import { QuoteChainChatboxComponent } from './quote-chain-chatbox.component';

function setup(syncing = false) {
  const session = new AbortController();
  const tombstoneCommitted$ = new Subject<TombCommit>();
  const events = new Subject<void>();
  const observeOrigin = vi.fn(() => events);
  const readQuoteTarget = vi.fn(async () => undefined);
  const commitTargets = vi.fn(
    async (messages: Message[], evidence?: QuoteEvidence) => ({
      messages,
      target: evidence?.outcome,
    }),
  );
  const target = { kind: 'origin', namespaceId: 8, originSeq: 42 } as const;
  const queryQuoteChain = vi.fn(() =>
    of({
      code: 0,
      data: {
        items: [
          syncing
            ? { kind: 'syncing', target }
            : { kind: 'missing', target: { kind: 'local', seq: 9 } },
        ],
        hasMore: syncing,
      },
    }),
  );

  TestBed.configureTestingModule({
    imports: [QuoteChainChatboxComponent],
    providers: [
      { provide: ComposerActivation, useValue: { hide: vi.fn(), disable: vi.fn() } },
      provideTransloco({
        config: { availableLangs: ['en'], defaultLang: 'en' },
        loader: InlineTranslocoLoader,
      }),
      {
        provide: SessionLifecycleService,
        useValue: { capture: () => session },
      },
      {
        provide: SessionStateService,
        useValue: { account: () => ({ userId: 12, account: 'alice' }) },
      },
      { provide: ClientStorage, useValue: { tombstoneCommitted$ } },
      {
        provide: MessageRepository,
        useValue: { readQuoteTarget, commitTargets },
      },
      { provide: MsgService, useValue: { queryQuoteChain } },
      { provide: DIALOG_COMPONENTS, useValue: {} },
      { provide: ToastService, useValue: {} },
      { provide: PLATFORM, useValue: { historyInterval: { observeOrigin } } },
    ],
  });
  const fixture = TestBed.createComponent(QuoteChainChatboxComponent);
  const host = fixture.componentInstance;
  host.bind({ kind: 'quote-chain', threadId: 7, seq: 9, recordKind: 'chat' });
  if (syncing)
    vi.spyOn(host.source, 'queryLocalQuoteChain').mockResolvedValue({
      items: [{ kind: 'syncing', target }],
      hasMore: true,
    });
  fixture.detectChanges();
  host.activate();
  return {
    fixture,
    session,
    tombstoneCommitted$,
    host,
    events,
    observeOrigin,
    readQuoteTarget,
    queryQuoteChain,
    target,
  };
}
afterEach(() => TestBed.resetTestingModule());

describe('mounted quote chain Chatbox', () => {
  it('waits for origin readiness and retains the same gap subscription across pending results', async () => {
    const { host, events, observeOrigin, queryQuoteChain, session } =
      setup(true);
    await vi.waitFor(() => expect(observeOrigin).toHaveBeenCalledOnce());
    expect(queryQuoteChain).not.toHaveBeenCalled();
    const gap = host.entries()[0];
    expect(gap.kind).toBe('quote-chain-gap');
    host.deactivate();
    events.next();
    await vi.waitFor(() => expect(queryQuoteChain).toHaveBeenCalledOnce());
    host.activate();
    expect(host.entries()[0]).toBe(gap);
    expect(observeOrigin).toHaveBeenCalledOnce();
    session.abort();
    expect(events.observed).toBe(false);
    expect(host.active()).toBe(false);
  });
  it('keeps the local miss and server result pending while inactive and applies padding on activation', async () => {
    const {
      host,
      fixture,
      readQuoteTarget,
      queryQuoteChain,
      tombstoneCommitted$,
    } = setup();
    host.deactivate();
    expect(host.show()).toBe(true);
    expect(host.idle()).toBe(false);
    host.setPresentation(true, true);
    host.requestPadding({ side: 'top', deltaPx: 14 });
    host.requestPadding({ side: 'bottom', deltaPx: 16 });
    await vi.waitFor(() => expect(queryQuoteChain).toHaveBeenCalledOnce());
    expect(readQuoteTarget).toHaveBeenCalledBefore(queryQuoteChain);
    expect(queryQuoteChain).toHaveBeenCalledWith({
      threadId: 7,
      target: { kind: 'local', seq: 9 },
      take: PAGE_SIZE,
    });
    host.check();
    expect(host.entries()[0].kind).toBe('quote-chain-window');
    expect(tombstoneCommitted$.observed).toBe(true);
    host.activate();
    expect(host.entries()[0].kind).toBe('missing');
    const list = fixture.nativeElement.querySelector('[role=list]');
    expect(list.previousElementSibling.offsetHeight).toBe(14);
    expect(list.nextElementSibling.offsetHeight).toBe(16);
    fixture.destroy();
    expect(tombstoneCommitted$.observed).toBe(false);
  });
});
