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
    contextId: '22fd4301-d9cb-485b-9244-9dbf4caec3dc',
    threadId: '11',
    placeholder: 'Message',
    initialDraft: '',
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

  const nextContextId = '3dee06d9-856c-4f68-98e2-9ce3edb941bb';

  it('delivers every same-turn event only for the visible context', () => {
    const service = TestBed.inject(NativeComposerService);
    const received: string[] = [];
    const subscription = service.events$.subscribe((event) =>
      received.push(event.kind),
    );
    service.show(context);
    const draft = {
      version: 1 as const,
      contextId: context.contextId,
      kind: 'draft' as const,
      text: 'hello',
      selectionStart: 5,
      selectionEnd: 5,
    };
    window.__SOMS_COMPOSER_EVENT__?.(draft);
    window.__SOMS_COMPOSER_EVENT__?.(draft);
    window.__SOMS_COMPOSER_EVENT__?.({
      version: 1,
      contextId: context.contextId,
      kind: 'sendText',
      text: 'hello',
    });
    window.__SOMS_COMPOSER_EVENT__?.({ ...draft, contextId: nextContextId });
    expect(received).toEqual(['draft', 'draft', 'sendText']);
    service.hideActive();
    window.__SOMS_COMPOSER_EVENT__?.(draft);
    expect(received).toHaveLength(3);
    subscription.unsubscribe();
  });

  it('switches owners before synchronous refresh callbacks and ignores stale geometry', () => {
    const service = TestBed.inject(NativeComposerService);
    const received = vi.fn();
    const subscription = service.events$.subscribe(received);
    service.show(context);
    const { contextId } = context;
    const update = vi.mocked(window.SomsShell!.updateComposer);
    service.refresh(nextContextId, contextId, {});
    expect(update).not.toHaveBeenCalled();
    const geometry = {
      version: 1 as const,
      kind: 'geometry' as const,
      composerHeightPx: 72,
      contextId: nextContextId,
    };
    update.mockImplementationOnce(() => {
      window.__SOMS_COMPOSER_EVENT__?.(geometry);
      window.__SOMS_COMPOSER_EVENT__?.({ ...geometry, contextId, composerHeightPx: 0 });
    });
    service.refresh(contextId, nextContextId, { theme: 'dark', requestGeometry: false });
    expect(JSON.parse(update.mock.calls[0][0])).toEqual({
      version: 1,
      contextId,
      nextContextId,
      theme: 'dark',
      requestGeometry: true,
    });
    expect(service.owns(nextContextId)).toBe(true);
    expect(received).toHaveBeenCalledExactlyOnceWith(geometry);
    expect(setLayoutOverride).toHaveBeenCalledTimes(1);
    expect(service.composerHeight()).toBe(72);
    expect(css('--soms-composer-height')).toBe('72px');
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
