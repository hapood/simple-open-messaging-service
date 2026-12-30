import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { Subject } from 'rxjs';
import { ChatInputComponent } from './chat-input.component';
import { ChatSurfaceLifecycle } from '../../components/message-thread/chat-surface-lifecycle';
import { ComposerActivation } from '../../components/message-thread/composer-activation';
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

describe('Web composer geometry', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('observes once and routes initial and changed sizes only to the active context UUID', () => {
    const callbacks: Array<() => void> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          callbacks.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );

    const sessionEvents$ = new Subject<ComposerSessionEvent>();
    const hostEvents$ = new Subject<ComposerHostEvent>();
    const adapter: Partial<PlatformComposer> = {
      usesNativeSurface: false,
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
      detach: vi.fn(async () => true),
      destroy: vi.fn(),
      setBounds: vi.fn(),
      hideNativeSurface: vi.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        ComposerActivation,
        { provide: COMPOSER_ADAPTER, useValue: adapter },
        { provide: ThemeService, useValue: { effective: () => 'light' } },
        {
          provide: TranslocoService,
          useValue: { translate: (key: string) => key },
        },
      ],
    });

    const composer = TestBed.inject(ComposerActivation);
    const active = TestBed.inject(ChatboxActivationService).register(
      signal({ kind: 'chat' as const, threadId: 8 }),
    );
    const lifecycle = new ChatSurfaceLifecycle();
    const binding = lifecycle.bind({ kind: 'chat', threadId: 8, readSeq: null });
    const host = { offsetHeight: 82 };
    let id = '';
    const input: ChatInputComponent = Object.assign(
      Object.create(ChatInputComponent.prototype),
      {
        contextId: () => id,
        boundContext: binding,
        hostElement: { nativeElement: host },
        applySnapshot: vi.fn(),
        getSegments: () => [],
      },
    );
    const stop = composer.mount(document.createElement('div'), input);
    const deps = {
      binding,
      lifecycle,
      dialogs: {} as DialogService,
      enabled: true,
      retainedHistory: false,
      mentionsEnabled: false,
      report: vi.fn(),
      memberSearch: vi.fn(),
      onMediaIntent: vi.fn(),
      onHostEvent: vi.fn(),
    };
    active.activate();
    composer.apply(active.info, deps);
    id = composer.context()!.contextId;
    composer.measureWeb(id);
    const first = id;

    // Switching to a new binding generates a new contextId and ignores stale measureWeb calls.
    lifecycle.unbind();
    const nextBinding = lifecycle.bind({
      kind: 'chat',
      threadId: 9,
      readSeq: null,
    });
    Object.assign(input, { boundContext: nextBinding });
    const report = vi.fn();
    composer.apply(active.info, { ...deps, binding: nextBinding, report });
    id = composer.context()!.contextId;
    expect(id).not.toBe(first);
    composer.measureWeb(first);
    expect(report).not.toHaveBeenCalled();

    composer.measureWeb(id);
    host.offsetHeight = 104;
    callbacks[0]!();
    active.deactivate();
    host.offsetHeight = 122;
    callbacks[0]!();
    expect(callbacks).toHaveLength(1);
    expect(deps.report.mock.calls).toEqual([[82]]);
    // A visible pane keeps measuring even when another pane takes focus.
    expect(report.mock.calls).toEqual([[82], [104], [122]]);
    stop();
  });
});
