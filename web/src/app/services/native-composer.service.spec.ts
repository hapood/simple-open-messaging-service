import {
  ApplicationRef,
  computed,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { KeyboardInsetService } from './keyboard-inset.service';
import {
  NativeComposerService,
  type NativeComposerContext,
} from './native-composer.service';

describe('NativeComposerService global geometry', () => {
  const context: NativeComposerContext = {
    version: 1,
    contextId: 7,
    threadId: '11',
    placeholder: 'Message',
    initialDraft: '',
    sending: false,
    canRecord: true,
    canUpload: true,
    mentionsEnabled: true,
    userId: 42,
    mentionAllLabel: 'Everyone',
    theme: 'system',
  };

  const inset = signal(0);
  const layoutOverride = signal<number | null>(null);
  const setLayoutOverride = vi
    .fn()
    .mockName('setLayoutOverride')
    .mockImplementation((_owner: object, value: number | null) =>
      layoutOverride.set(value),
    );
  let originalUserAgent: string;
  let originalTauriInternals: Window['__TAURI_INTERNALS__'];
  let originalShell: Window['SomsShell'];

  const flush = (): void => TestBed.inject(ApplicationRef).tick();
  const css = (name: string): string =>
    document.documentElement.style.getPropertyValue(name);

  beforeEach(() => {
    originalUserAgent = navigator.userAgent;
    originalTauriInternals = window.__TAURI_INTERNALS__;
    originalShell = window.SomsShell;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Android test WebView',
    });
    window.__TAURI_INTERNALS__ = {};
    window.SomsShell = {
      getSafeInsets: () => '{"top":0,"bottom":24}',
      setSystemBarTheme: vi.fn(),
      showComposer: vi.fn().mockName('showComposer'),
      hideComposer: vi.fn().mockName('hideComposer'),
      setDebugLogging: vi.fn(),
      getViewportSnapshot: () => 'null',
      setImeVisible: vi.fn(),
      setComposerBounds: vi.fn(),
      updateComposer: vi.fn(),
      acknowledgeComposerAction: vi.fn(),
      clearWebViewCache: vi.fn(),
      backgroundTask: vi.fn(),
    } satisfies NonNullable<Window['SomsShell']>;
    inset.set(0);
    layoutOverride.set(null);
    setLayoutOverride.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: KeyboardInsetService,
          useValue: {
            inset: inset.asReadonly(),
            layoutOverride: layoutOverride.asReadonly(),
            open: computed(() => inset() > 0),
            setLayoutOverride,
          } satisfies Pick<
            KeyboardInsetService,
            'inset' | 'layoutOverride' | 'open' | 'setLayoutOverride'
          >,
        },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: originalUserAgent,
    });
    window.__TAURI_INTERNALS__ = originalTauriInternals;
    window.SomsShell = originalShell;
    delete window.__SOMS_COMPOSER_EVENT__;
    const root = document.documentElement;
    root.style.removeProperty('--soms-composer-height');
    root.style.removeProperty('--soms-content-bottom-reserve');
    root.style.removeProperty('--soms-snackbar-bottom-offset');
  });

  it('delivers every same-turn event and rejects stale context/sequence callbacks', () => {
    const service = TestBed.inject(NativeComposerService);
    const received: string[] = [];
    const subscription = service.events$.subscribe((event) =>
      received.push(event.kind),
    );
    service.show(context);
    const draft = {
      version: 1 as const,
      contextId: 7,
      sequence: 1,
      kind: 'draft' as const,
      text: 'hello',
      selectionStart: 5,
      selectionEnd: 5,
    };
    window.__SOMS_COMPOSER_EVENT__?.(draft);
    window.__SOMS_COMPOSER_EVENT__?.({ ...draft, sequence: 2 });
    window.__SOMS_COMPOSER_EVENT__?.({
      version: 1,
      contextId: 7,
      sequence: 3,
      kind: 'sendText',
      actionId: 9,
      text: 'hello',
    });
    window.__SOMS_COMPOSER_EVENT__?.(draft);
    window.__SOMS_COMPOSER_EVENT__?.({ ...draft, sequence: 4.5 });
    window.__SOMS_COMPOSER_EVENT__?.({ ...draft, contextId: 8, sequence: 10 });
    expect(received).toEqual(['draft', 'draft', 'sendText']);
    service.hideActive();
    window.__SOMS_COMPOSER_EVENT__?.({ ...draft, sequence: 4 });
    expect(received).toHaveLength(3);
    service.show({ ...context, contextId: 8 });
    window.__SOMS_COMPOSER_EVENT__?.({ ...draft, contextId: 8 });
    expect(received).toHaveLength(4);
    // The native show command resets its sequence even for the same context.
    service.show({ ...context, contextId: 8 });
    window.__SOMS_COMPOSER_EVENT__?.({ ...draft, contextId: 8 });
    expect(received).toHaveLength(5);
    subscription.unsubscribe();
  });

  it('leaves boot geometry untouched until the shell reports native bounds', () => {
    const service = TestBed.inject(NativeComposerService);
    expect(service.composerHeight()).toBeNull();
    document.documentElement.style.setProperty(
      '--soms-composer-height',
      '74px',
    );
    service.show(context);
    flush();

    expect(css('--soms-composer-height')).toBe('74px');
  });

  it('publishes composer and system IME geometry independently', () => {
    const service = TestBed.inject(NativeComposerService);
    service.show(context);
    inset.set(320);
    window.__SOMS_COMPOSER_EVENT__?.({
      version: 1,
      contextId: context.contextId,
      sequence: 1,
      kind: 'geometry',
      composerHeightPx: 60.9,
    });
    flush();

    expect(css('--soms-composer-height')).toBe('60px');
  });

  it('keeps split emoji geometry cached across a temporary hide', () => {
    const service = TestBed.inject(NativeComposerService);
    service.show(context);
    expect(service.active()).toBe(true);
    inset.set(320);
    window.__SOMS_COMPOSER_EVENT__?.({
      version: 1,
      contextId: context.contextId,
      sequence: 1,
      kind: 'geometry',
      composerHeightPx: 64,
    });
    flush();

    expect(css('--soms-composer-height')).toBe('64px');

    service.hide(context.contextId);
    flush();
    expect(service.active()).toBe(false);
    expect(css('--soms-composer-height')).toBe('64px');
    expect(service.composerHeight()).toBe(64);

    service.resetGeometry();
    expect(css('--soms-composer-height')).toBe('0px');
    expect(service.composerHeight()).toBe(0);

    service.show(context);
    expect(service.active()).toBe(true);
    service.hideActive();
    expect(service.active()).toBe(false);
  });
});
