import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { uuid } from '../../lib/uuid';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import { DialogService } from '../../services/dialog.service';
import { ComposerActivation } from './composer-activation';
import { ChatSurfaceLifecycle } from './chat-surface-lifecycle';
import { TranslocoService } from '@jsverse/transloco';
import { ComposerDraftService } from '../../services/composer-draft.service';
import { KeyboardInsetService } from '../../services/keyboard-inset.service';
import { LinkCardGenerationService } from '../../services/link-card-generation.service';
import { PLATFORM } from '../../services/platform-bridge';
import { SessionStateService } from '../../services/session-state.service';
import { ThemeService } from '../../services/theme.service';
import { NativeComposerActivation } from './native-composer-activation';

function setup() {
  const shell = {
    showComposer: vi.fn(),
    updateComposer: vi.fn(),
    setComposerBounds: vi.fn(),
    hideComposer: vi.fn(),
  };
  const get = vi.fn(() => ({ plainText: 'saved' }));
  TestBed.configureTestingModule({
    providers: [
      { provide: PLATFORM, useValue: { kind: 'android', shell } },
      {
        provide: KeyboardInsetService,
        useValue: { setLayoutOverride: vi.fn() },
      },
      { provide: ComposerDraftService, useValue: { get } },
      { provide: LinkCardGenerationService, useValue: {} },
      { provide: ThemeService, useValue: { effective: () => 'dark' } },
      {
        provide: SessionStateService,
        useValue: { account: () => ({ userId: 3 }) },
      },
      {
        provide: TranslocoService,
        useValue: { translate: (key: string) => key },
      },
    ],
  });
  const create = () =>
    TestBed.runInInjectionContext(() => new NativeComposerActivation());
  const abort = new AbortController();
  const binding = { threadId: 8, initialReadSeq: 0, signal: abort.signal };
  return {
    shell,
    get,
    create,
    abort,
    binding,
    bounds: new DOMRect(0, 0, 320, 640),
  };
}

describe('NativeComposerActivation', () => {
  afterEach(() => {
    delete window.__SOMS_COMPOSER_EVENT__;
  });

  it('uses the active info reference for commands, independent of retained content', () => {
    const { shell } = setup();
    const service = TestBed.runInInjectionContext(() => new ComposerActivation());
    const activation = TestBed.inject(ChatboxActivationService);
    const chat = activation.register(signal({ kind: 'chat' as const, threadId: 8 }));
    const sameValue = signal({ kind: 'chat' as const, threadId: 8 });
    const quote = activation.register(signal({ kind: 'quote-chain' as const, threadId: 8, seq: 1 }));
    const lifecycle = new ChatSurfaceLifecycle();
    const binding = lifecycle.bind({ kind: 'chat', threadId: 8, readSeq: null });
    const deps = {
      binding, lifecycle, dialogs: {} as DialogService,
      enabled: true, avoided: false, retainedHistory: false, mentionsEnabled: false,
      report: vi.fn(), memberSearch: vi.fn(), input: vi.fn(),
    };
    service.setWorkspaceGeometry(new DOMRect(0, 40, 400, 800), true);
    service.setWorkspaceVisible(true);
    chat.activate();
    service.apply(sameValue, deps);
    expect(service.context()).toBeNull();
    service.apply(chat.info, deps);
    const firstId = service.context()!.contextId;
    service.disable(sameValue);
    expect(service.interactive()).toBe(true);
    service.disable(chat.info);
    chat.deactivate();
    expect(service.interactive()).toBe(false);
    expect(service.visible()).toBe(true);
    expect(shell.hideComposer).not.toHaveBeenCalled();
    quote.activate();
    service.hide(quote.info);
    service.apply(chat.info, deps);
    expect(service.visible()).toBe(false);
    expect(service.context()?.binding).toBe(binding);
    service.setWorkspaceVisible(false);
    service.setWorkspaceVisible(true);
    expect(service.visible()).toBe(false);
    chat.activate();
    service.apply(chat.info, { ...deps });
    const secondId = service.context()!.contextId;
    expect(secondId).not.toBe(firstId);
    const input = { kind: 'send' as const, source: 'web' as const, request: { kind: 'text' as const, text: 'hello' } };
    service.input(firstId, input);
    expect(deps.input).not.toHaveBeenCalled();
    service.input(secondId, input);
    expect(deps.input).toHaveBeenCalledExactlyOnceWith(input);
    service.hide(quote.info);
    expect(service.interactive()).toBe(true);
    const finalBounds = new DOMRect(60, 40, 340, 800);
    service.setWorkspaceGeometry(finalBounds, false);
    expect(service.visible()).toBe(false);
    service.apply(chat.info, { ...deps, avoided: true });
    service.setWorkspaceGeometry(finalBounds, true);
    expect(service.visible()).toBe(false);
    service.apply(chat.info, deps);
    expect(service.visible()).toBe(true);
    expect(JSON.parse(shell.setComposerBounds.mock.lastCall![0])).toMatchObject({left: 60, width: 340});
    service.setWorkspaceVisible(false);
    expect(service.visible()).toBe(false);
    lifecycle.unbind();
    expect(service.context()).toBeNull();
  });

  it('requests geometry on every activation without replaying the draft', () => {
    const { create, shell, get, binding, bounds } = setup();
    const owner = create();
    owner.apply(binding, true, bounds, uuid());
    const id = owner.contextId;
    owner.draft.set('edited');
    owner.apply(binding, true, bounds, uuid());
    owner.apply(binding, true, bounds, uuid());
    expect(shell.showComposer).toHaveBeenCalledTimes(1);
    expect(JSON.parse(shell.showComposer.mock.calls[0][0]).initialDraft).toBe(
      'saved',
    );
    expect(shell.updateComposer).toHaveBeenCalledTimes(2);
    let expected = id;
    for (const [raw] of shell.updateComposer.mock.calls) {
      const patch = JSON.parse(raw);
      expect(patch).toMatchObject({ contextId: expected, requestGeometry: true });
      expect(patch.nextContextId).not.toBe(expected);
      expected = patch.nextContextId;
      expect(patch).not.toHaveProperty('initialDraft');
    }
    owner.hide();
    expect(owner.contextId).toBeNull();
    expect(owner.threadId).toBe(8);
    owner.apply(binding, true, bounds, uuid());
    expect(owner.contextId).not.toBe(id);
    expect(JSON.parse(shell.showComposer.mock.calls[1][0]).initialDraft).toBe(
      'edited',
    );
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('rejects stale refresh, abort and release after takeover', () => {
    const { create, shell, abort, binding, bounds } = setup();
    const previous = create();
    previous.apply(binding, false, bounds, uuid());
    const current = create();
    current.apply(
      { ...binding, threadId: 9, signal: new AbortController().signal },
      false,
      bounds,
      uuid(),
    );
    expect(previous.contextId).toBeNull();
    previous.apply(binding, false, bounds, uuid());
    abort.abort();
    previous.apply(binding, false, bounds, uuid());
    previous.release();
    expect(shell.hideComposer).not.toHaveBeenCalled();
    expect(shell.showComposer).toHaveBeenCalledTimes(2);
    expect(previous.threadId).toBeNull();
    expect(current.contextId).not.toBeNull();
    current.release();
    expect(shell.hideComposer).toHaveBeenCalledTimes(1);
  });
});
