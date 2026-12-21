import { ChatboxKeyboardPadding } from '../components/message-thread/chatbox-keyboard-padding';
import { ChatboxPadding } from '../components/message-thread/chatbox-padding';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import {
  KeyboardInsetService,
} from './keyboard-inset.service';

// Zoneless: no fakeAsync/tick. Signal-driven updates are flushed via TestBed/ApplicationRef tick.
// The platform keyboard is a module singleton per host, so each test sets explicit values instead of
// relying on a clean starting state.

describe('KeyboardInsetService', () => {
  const originalUserAgent = navigator.userAgent;
  let realVv: VisualViewport | null;
  let realClientHeight: PropertyDescriptor | undefined;
  let layoutHeight: number;
  const setImeVisible = vi.fn().mockName('setImeVisible');

  function native(
    height: number,
    layout: number,
    extra: Partial<
      import('./keyboard-observation').NativeKeyboardObservation
    > = {},
  ): void {
    window.__SOMS_VIEWPORT__!({
      source: 'android-insets',
      bottomOcclusion: Math.max(0, layout - height),
      targetBottomOcclusion: Math.max(0, layout - height),
      timestamp: performance.now(),
      phase: 'settled',
      duration: null,
      animationId: null,
      rawWindowIme: Math.max(0, layout - height),
      viewport: { height, layoutHeight: layout, offsetTop: 0 },
      ...extra,
    });
  }

  /** The Android host: the Tauri shell, an Android UA and the Kotlin shell bridge. */
  function asAndroid(): void {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Android test WebView',
    });
    window.__TAURI_INTERNALS__ = {};
    window.SomsShell = {
      getViewportSnapshot: () => 'null',
      setImeVisible,
      getSafeInsets: () => '{"top":0,"bottom":0}',
      setSystemBarTheme: vi.fn(),
      setDebugLogging: vi.fn(),
      showComposer: vi.fn(),
      setComposerBounds: vi.fn(),
      updateComposer: vi.fn(),
      acknowledgeComposerAction: vi.fn(),
      hideComposer: vi.fn(),
      clearWebViewCache: vi.fn(),
      backgroundTask: vi.fn(),
    } satisfies NonNullable<Window['SomsShell']>;
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    realVv = window.visualViewport;
    // Pin the layout height so the occlusion is deterministic regardless of the test iframe size.
    layoutHeight = 1000;
    if (!realClientHeight) {
      realClientHeight = Object.getOwnPropertyDescriptor(
        document.documentElement,
        'clientHeight',
      );
      Object.defineProperty(document.documentElement, 'clientHeight', {
        get: () => layoutHeight,
        configurable: true,
      });
    }
    setImeVisible.mockClear();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    // Restore the real visualViewport (tests that faked it replaced it on the window).
    Object.defineProperty(window, 'visualViewport', {
      value: realVv,
      configurable: true,
      writable: true,
    });
    if (realClientHeight) {
      Object.defineProperty(
        document.documentElement,
        'clientHeight',
        realClientHeight,
      );
      realClientHeight = undefined;
    }
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: originalUserAgent,
    });
    delete window.__TAURI_INTERNALS__;
    delete window.SomsShell;
  });

  it('rejects missing native facts rather than converting them into measured zeros', () => {
    asAndroid();
    const svc = TestBed.inject(KeyboardInsetService);
    const received: unknown[] = [];
    svc.observations.subscribe((value) => received.push(value));
    native(700, 1000, { duration: undefined });
    native(700, 1000, { rawWindowIme: undefined });
    expect(received).toEqual([]);
    expect(svc.inset()).toBe(0);
    native(700, 1000, { duration: null, rawWindowIme: null });
    expect(received).toHaveLength(1);
  });

  it('scopes the layout override to its owner', () => {
    const svc = TestBed.inject(KeyboardInsetService);
    const owner = {};
    const stranger = {};

    svc.setLayoutOverride(owner, 12.9);
    expect(svc.layoutOverride()).toBe(12);

    svc.setLayoutOverride(stranger, null);
    expect(svc.layoutOverride()).toBe(12);

    svc.setLayoutOverride(owner, null);
    expect(svc.layoutOverride()).toBeNull();
  });

  it('derives a native visible viewport height exactly like a browser visual viewport', () => {
    asAndroid();
    const svc = TestBed.inject(KeyboardInsetService);
    expect(svc.inset()).toBe(0);

    // Kotlin reports the visible part of the 1000px WebView: the keyboard covers 300px.
    native(700, 1000);
    expect(svc.inset()).toBe(300);
    expect(svc.open()).toBe(true);

    native(1000, 1000);
    expect(svc.inset()).toBe(0);
    expect(svc.open()).toBe(false);

    native(1050, 1000); // taller than the layout → negative occlusion clamps to 0
    expect(svc.inset()).toBe(0);

    native(876.1, 1000); // fractional → truncated
    expect(svc.inset()).toBe(123);
  });

  it('does not interpret an asynchronous page resize as native keyboard compensation', () => {
    asAndroid();
    const svc = TestBed.inject(KeyboardInsetService);

    native(700, 1000);
    expect(svc.inset()).toBe(300);

    layoutHeight = 700;
    window.dispatchEvent(new Event('resize'));
    expect(svc.inset()).toBe(300);
    // Only a new host measurement establishes changed coverage.
    native(700, 700);
    expect(svc.inset()).toBe(0);
  });

  it('reports a rotation correctly while the page lags behind the WebView', () => {
    asAndroid();
    const svc = TestBed.inject(KeyboardInsetService);

    // Kotlin has laid the WebView out at 360px while the page still reports its previous 1000px: using
    // the page's height would invent a 640px keyboard.
    native(360, 360);
    expect(svc.inset()).toBe(0);

    // A keyboard covering 200px of the shorter WebView.
    native(160, 360);
    expect(svc.inset()).toBe(200);

    // The page catches up with the rotation: the same occlusion, no jump.
    layoutHeight = 360;
    window.dispatchEvent(new Event('resize'));
    expect(svc.inset()).toBe(200);
  });

  it('delivers rapid observations and equal-height phases without coalescing', () => {
    asAndroid();
    const svc = TestBed.inject(KeyboardInsetService);
    const values: import('./keyboard-observation').KeyboardObservation[] = [];
    const subscription = svc.observations.subscribe((value) =>
      values.push(value),
    );
    native(1000, 1000, {
      timestamp: 10,
      phase: 'animating',
      targetBottomOcclusion: 300,
      animationId: 1,
      duration: 200,
    });
    native(900, 1000, {
      timestamp: 20,
      phase: 'animating',
      targetBottomOcclusion: 300,
      animationId: 1,
    });
    native(900, 1000, { timestamp: 21, phase: 'settled', animationId: 1 });
    native(900, 1000, {
      timestamp: 22,
      phase: 'animating',
      targetBottomOcclusion: 0,
      animationId: 2,
    });
    expect(values.map((v) => v.phase)).toEqual([
      'animating',
      'animating',
      'settled',
      'animating',
    ]);
    expect(values[1].estimatedVelocity).toBe(10);
    expect(values[0].duration).toBe(200);
    TestBed.resetTestingModule();
    native(1000, 1000, { timestamp: 30, phase: 'settled' });
    expect(values.length).toBe(5); // native hook survives Angular teardown
    subscription.unsubscribe();
  });

  it('attaches once to an already-open panel, buffers inactive updates and rebinds only latest fact', () => {
    asAndroid();
    const svc = TestBed.inject(KeyboardInsetService);
    native(800, 1000, { timestamp: 10, phase: 'animating', targetBottomOcclusion: 300, animationId: 4 });
    const padding = new ChatboxPadding();
    const request = vi.fn((change: import('../components/message-thread/chatbox-padding.contract').PaddingChange) => padding.request(change));
    const producer = new ChatboxKeyboardPadding(request);
    const subscription = svc.observations.subscribe(value => producer.observe(value));
    expect(request.mock.calls.map(([change]) => change.deltaPx)).toEqual([300]);
    padding.check(false, vi.fn());
    native(750, 1000, { timestamp: 20, phase: 'animating', targetBottomOcclusion: 300, animationId: 4 });
    expect(request).toHaveBeenCalledTimes(1);
    const apply = vi.fn();
    padding.check(true, apply);
    padding.check(false, apply);
    padding.check(true, apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(padding.current.bottom).toBe(300);
    subscription.unsubscribe();
    native(720, 1000, { timestamp: 30, phase: 'settled', targetBottomOcclusion: 280 });
    expect(request).toHaveBeenCalledTimes(1);
    const rebound: import('./keyboard-observation').KeyboardObservation[] = [];
    const next = svc.observations.subscribe(value => rebound.push(value));
    expect(rebound).toHaveLength(1);
    expect(rebound[0]).toMatchObject({ bottomOcclusion: 280, targetBottomOcclusion: 280,
      phase: 'settled', duration: null, animationId: null, estimatedVelocity: null });
    const reboundRequest = vi.fn();
    const reboundProducer = new ChatboxKeyboardPadding(reboundRequest);
    reboundProducer.observe(rebound[0]);
    reboundProducer.observe(rebound[0]);
    expect(reboundRequest.mock.calls.map(([change]) => change.deltaPx)).toEqual([280]);
    next.unsubscribe();
  });

  it('forwards a visibility request to the native shell and rejects it on other hosts', () => {
    asAndroid();
    const android = TestBed.inject(KeyboardInsetService);
    const requestId = android.setVisible(true);
    expect(typeof requestId).toBe('number');
    expect(setImeVisible).toHaveBeenCalledWith(true, requestId);
    TestBed.resetTestingModule();

    delete window.__TAURI_INTERNALS__;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: originalUserAgent,
    });
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    const browser = TestBed.inject(KeyboardInsetService);
    expect(browser.setVisible(false)).toBeNull();
    expect(setImeVisible).toHaveBeenCalledTimes(1);
  });

  it('browser installs no viewport listeners and never requests keyboard padding', () => {
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: { height: 700, offsetTop: 0, addEventListener, removeEventListener },
    });
    const svc = TestBed.inject(KeyboardInsetService);
    const request = vi.fn();
    const producer = new ChatboxKeyboardPadding(request);
    const subscription = svc.observations.subscribe(value => producer.observe(value));
    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('scroll'));
    expect(addEventListener).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(svc.inset()).toBe(0);
    expect(svc.setVisible(true)).toBeNull();
    subscription.unsubscribe();
    TestBed.resetTestingModule();
    expect(removeEventListener).not.toHaveBeenCalled();
  });
});
