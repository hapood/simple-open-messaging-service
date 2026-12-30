import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { Subject } from 'rxjs';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import { COMPOSER_ADAPTER } from '../../services/composer/composer-adapter.provider';
import {
  IDLE_COMPOSER_LINK_VIEW,
  type ComposerHostEvent,
  type ComposerSessionEvent,
  type PlatformComposer,
} from '../../services/composer/composer-session.contract';
import type { DialogService } from '../../services/dialog.service';
import { ThemeService } from '../../services/theme.service';
import { ChatSurfaceLifecycle } from './chat-surface-lifecycle';
import { ComposerActivation } from './composer-activation';

describe('ComposerActivation unified session & avoidance leases', () => {
  function setup(usesNativeSurface = true) {
    const sessionEvents$ = new Subject<ComposerSessionEvent>();
    const hostEvents$ = new Subject<ComposerHostEvent>();
    const adapter = {
      composerId: 'test-pane',
      destroy: vi.fn(),
      usesNativeSurface,
      sessionEvents$: sessionEvents$.asObservable(),
      hostEvents$: hostEvents$.asObservable(),
      attach: vi.fn(async (contextId: string, threadId: number) => ({
        contextId,
        threadId,
        segments: [],
        quote: null,
        link: IDLE_COMPOSER_LINK_VIEW,
      })),
      updatePresentation: vi.fn(async () => {}),
      setBounds: vi.fn(),
      hideNativeSurface: vi.fn(),
      setDetectedLink: vi.fn(async () => {}),
      openLinkCard: vi.fn(async () => {}),
      retryLinkCard: vi.fn(async () => {}),
      recordLinkGeneration: vi.fn(async () => {}),
      completeLinkSend: vi.fn(async () => true),
      setQuote: vi.fn(async () => {}),
      clearQuote: vi.fn(async () => {}),
      activateQuote: vi.fn(async () => {}),
      appendText: vi.fn(async () => {}),
      send: vi.fn(async () => 'sent' as const),
      detach: vi.fn(async () => true),
    } satisfies PlatformComposer;

    TestBed.configureTestingModule({
      providers: [
        ComposerActivation,
        { provide: COMPOSER_ADAPTER, useValue: adapter },
        { provide: ThemeService, useValue: { effective: () => 'dark' } },
        {
          provide: TranslocoService,
          useValue: { translate: (key: string) => key },
        },
      ],
    });
    return {
      adapter,
      sessionEvents$,
      hostEvents$,
      service: TestBed.inject(ComposerActivation),
      activation: TestBed.inject(ChatboxActivationService),
    };
  }

  it('uses active info identity, reference-counted avoidance leases, and single-exit detach', async () => {
    const { adapter, hostEvents$, service, activation } = setup(true);
    const chat = activation.register(
      signal({ kind: 'chat' as const, threadId: 8 }),
    );
    const sameValue = signal({ kind: 'chat' as const, threadId: 8 });
    const quote = activation.register(
      signal({ kind: 'quote-chain' as const, threadId: 8, seq: 1 }),
    );
    const lifecycle = new ChatSurfaceLifecycle();
    const binding = lifecycle.bind({ kind: 'chat', threadId: 8, readSeq: null });
    const deps = {
      binding,
      lifecycle,
      dialogs: {} as DialogService,
      enabled: true,
      retainedHistory: false,
      mentionsEnabled: true,
      report: vi.fn(),
      memberSearch: vi.fn(),
      onMediaIntent: vi.fn(),
      onHostEvent: vi.fn(),
    };

    service.setWorkspaceGeometry(new DOMRect(0, 40, 400, 800), true);
    service.setWorkspaceVisible(true);
    chat.activate();

    service.apply(chat.info, deps);
    // A different caller cannot take over the pane with an identical value.
    service.apply(sameValue, deps);
    expect(service.context()?.info).toBe(chat.info);
    const firstId = service.context()!.contextId;
    await Promise.resolve();
    expect(adapter.attach).toHaveBeenCalledTimes(1);
    expect(adapter.setBounds).toHaveBeenCalledWith(
      firstId,
      expect.objectContaining({ left: 0, top: 40, width: 400, height: 800 }),
    );

    // Reference-counted avoidance leases hide the surface without detaching the session!
    const releaseDialogA = service.acquireAvoidance({ name: 'dlg-a' });
    const releaseDialogB = service.acquireAvoidance({ name: 'dlg-b' });
    expect(service.visible()).toBe(false);
    expect(adapter.hideNativeSurface).toHaveBeenCalledWith(firstId);
    expect(adapter.detach).not.toHaveBeenCalled();

    releaseDialogA();
    expect(service.visible()).toBe(false);
    releaseDialogB();
    expect(service.visible()).toBe(true);
    expect(adapter.attach).toHaveBeenCalledTimes(1);

    // Host events for stale contextIds are ignored; active contextId events deliver.
    hostEvents$.next({ kind: 'jumpToQuote', contextId: 'stale', seq: 5 });
    expect(deps.onHostEvent).not.toHaveBeenCalled();
    hostEvents$.next({ kind: 'jumpToQuote', contextId: firstId, seq: 5 });
    expect(deps.onHostEvent).toHaveBeenCalledExactlyOnceWith({
      kind: 'jumpToQuote',
      contextId: firstId,
      seq: 5,
    });

    // Disabling / switching to quote-chain detaches once via the single save exit.
    service.disable(sameValue);
    expect(service.interactive()).toBe(true);
    service.disable(chat.info);
    chat.deactivate();
    expect(adapter.detach).toHaveBeenCalledTimes(1);
    expect(adapter.detach).toHaveBeenCalledWith(firstId, undefined);

    lifecycle.unbind();
    quote.activate();
    service.hide(quote.info);
    expect(service.visible()).toBe(false);

    // Workspace hide while detached does not double-save.
    service.setWorkspaceVisible(false);
    expect(adapter.detach).toHaveBeenCalledTimes(1);

    lifecycle.unbind();
    expect(service.context()).toBeNull();
  });
});
