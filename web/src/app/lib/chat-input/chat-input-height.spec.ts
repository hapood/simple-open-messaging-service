import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { EMPTY } from 'rxjs';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import { ComposerActivation } from '../../components/message-thread/composer-activation';
import { ChatSurfaceLifecycle } from '../../components/message-thread/chat-surface-lifecycle';
import { ComposerDraftService } from '../../services/composer-draft.service';
import { LinkCardGenerationService } from '../../services/link-card-generation.service';
import { NativeComposerService } from '../../services/native-composer.service';
import { SessionStateService } from '../../services/session-state.service';
import { ThemeService } from '../../services/theme.service';
import type { DialogService } from '../../services/dialog.service';
import { ChatInputComponent } from './chat-input.component';

describe('Web composer geometry', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('observes once and routes initial and changed sizes only to the active UUID', () => {
    const callbacks: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { callbacks.push(callback); }
      observe() {}
      disconnect() {}
    });
    TestBed.configureTestingModule({ providers: [
      ComposerActivation,
      { provide: NativeComposerService, useValue: { supported: false, events$: EMPTY } },
      ...[ComposerDraftService, LinkCardGenerationService, SessionStateService, ThemeService, TranslocoService]
        .map(provide => ({ provide, useValue: {} })),
    ] });
    const composer = TestBed.inject(ComposerActivation);
    const active = TestBed.inject(ChatboxActivationService).register(signal({ kind: 'chat' as const, threadId: 8 }));
    const lifecycle = new ChatSurfaceLifecycle();
    const binding = lifecycle.bind({ kind: 'chat', threadId: 8, readSeq: null });
    const host = { offsetHeight: 82 };
    let id = '';
    const input: ChatInputComponent = Object.assign(Object.create(ChatInputComponent.prototype), {
      contextId: () => id, boundContext: binding, hostElement: { nativeElement: host },
    });
    const stop = composer.mount(document.createElement('div'), input);
    const deps = {
      binding, lifecycle, dialogs: {} as DialogService, container: document.createElement('div'),
      enabled: true, avoided: false, retainedHistory: false, mentionsEnabled: false,
      report: vi.fn(), memberSearch: vi.fn(), input: vi.fn(),
    };
    active.activate();
    composer.apply(active.info, deps);
    id = composer.context()!.contextId;
    composer.measureWeb(id);
    const first = id;
    const report = vi.fn();
    composer.apply(active.info, { ...deps, report });
    callbacks[0]();
    id = composer.context()!.contextId;
    expect(id).not.toBe(first);
    composer.measureWeb(first);
    expect(report).not.toHaveBeenCalled();
    composer.measureWeb(id);
    host.offsetHeight = 104;
    callbacks[0]();
    active.deactivate();
    host.offsetHeight = 122;
    callbacks[0]();
    expect(callbacks).toHaveLength(1);
    expect(deps.report.mock.calls).toEqual([[82]]);
    expect(report.mock.calls).toEqual([[82], [104]]);
    stop();
  });
});
