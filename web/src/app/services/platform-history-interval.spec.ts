import { nativeHistoryInterval } from './platform/history-interval.adapter';
import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY } from 'rxjs';
import { GapIntervalService } from '../components/message-cards/gap-interval.service';
import {
  browserHistoryInterval,
  nativeGapInterval,
  type NativeIntervalEvent,
} from './history-interval';
import { injectPlatform, PLATFORM } from './platform-bridge';
import { SessionLifecycleService } from './session-lifecycle.service';
import { SessionStateService } from './session-state.service';
import { API_PREFIX } from './constants';

const bounds = { threadId: 7, left: 10, right: 100 };

function host(kind: 'browser' | 'desktop' | 'android'): void {
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: kind === 'android' ? 'Android test WebView' : 'Desktop test',
  });
  if (kind === 'browser') delete window.__TAURI_INTERNALS__;
  else window.__TAURI_INTERNALS__ = {};
}

describe('unified history interval platform', () => {
  const originalUserAgent = navigator.userAgent;
  const originalInternals = window.__TAURI_INTERNALS__;
  const originalTauri = window.__TAURI__;

  beforeEach(() => {
    TestBed.resetTestingModule();
    host('browser');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: originalUserAgent,
    });
    window.__TAURI_INTERNALS__ = originalInternals;
    window.__TAURI__ = originalTauri;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps an injected platform live across browser, desktop and Android selection', () => {
    const platform = TestBed.runInInjectionContext(injectPlatform);
    expect(platform).toBe(TestBed.inject(PLATFORM));
    expect(platform.kind).toBe('browser');
    expect(platform.historyInterval).toBe(browserHistoryInterval);
    host('desktop');
    expect(platform.kind).toBe('desktop');
    expect(platform.historyInterval).toBe(nativeHistoryInterval);
    host('android');
    expect(platform.kind).toBe('android');
    expect(platform.historyInterval).toBe(nativeHistoryInterval);
    host('browser');
    expect(platform.historyInterval).toBe(browserHistoryInterval);
  });

  it('opens a credentialed browser interval only on subscription and closes on abort', () => {
    const close = vi.fn();
    const open = vi.fn();
    class FakeEventSource {
      constructor(url: string, options: EventSourceInit) {
        open(url, options);
      }
      addEventListener = vi.fn();
      onerror: (() => void) | null = null;
      close = close;
    }
    vi.stubGlobal('EventSource', FakeEventSource);
    const abort = new AbortController();
    const events = TestBed.inject(PLATFORM).historyInterval.observe(
      bounds,
      abort.signal,
      42,
    );
    expect(open).not.toHaveBeenCalled();
    events.subscribe();
    expect(open).toHaveBeenCalledExactlyOnceWith(
      `${API_PREFIX}/message/history-interval?threadId=7&left=10&right=100`,
      { withCredentials: true },
    );
    abort.abort();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each(['desktop', 'android'] as const)(
    'delegates %s intervals to Rust with the admitted account and cancels registration',
    async (kind) => {
      host(kind);
      const invoke = vi.fn(async () => 'request-7');
      class Channel<T> {
        constructor(public onmessage: (message: T) => void = () => {}) {}
      }
      window.__TAURI__ = nativeTauriFixture({ core: { Channel, invoke } });
      const abort = new AbortController();
      TestBed.inject(PLATFORM)
        .historyInterval.observe(bounds, abort.signal, 42)
        .subscribe();
      expect(invoke).toHaveBeenCalledExactlyOnceWith(
        'native_message_history_interval_observe',
        {
          userId: 42,
          threadId: 7,
          left: 10,
          right: 100,
          events: expect.any(Channel),
        },
      );
      await Promise.resolve();
      abort.abort();
      await Promise.resolve();
      expect(invoke).toHaveBeenLastCalledWith('native_message_history_cancel', {
        requestId: 'request-7',
      });
    },
  );

  it('waits for matching reference readiness and forwards later browser notifications', () => {
    const open = vi.fn();
    const close = vi.fn();
    const stream = new EventTarget();
    vi.stubGlobal(
      'EventSource',
      class {
        constructor(url: string, options: EventSourceInit) {
          open(url, options);
        }
        addEventListener = stream.addEventListener.bind(stream);
        close = close;
      },
    );
    const target = { threadId: 7, namespaceId: 0, originSeq: 79 };
    const abort = new AbortController();
    const next = vi.fn();
    const events = TestBed.inject(PLATFORM).historyInterval.observeOrigin(
      target,
      abort.signal,
      42,
    );
    expect(open).not.toHaveBeenCalled();
    events.subscribe(next);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      `${API_PREFIX}/message/quote-origin?threadId=7&namespaceId=0&originSeq=79`,
      { withCredentials: true },
    );
    const emit = (value: unknown) =>
      stream.dispatchEvent(
        new MessageEvent('quote-origin', { data: JSON.stringify(value) }),
      );
    emit({ ...target, threadId: 8 });
    emit({ ...target, namespaceId: 1 });
    emit({ ...target, originSeq: 80 });
    expect(next).not.toHaveBeenCalled();
    emit(target);
    emit(target);
    abort.abort();
    emit(target);
    expect(next).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(['desktop', 'android'] as const)(
    'registers %s origin observation and cancels late registration',
    async (kind) => {
      host(kind);
      const invoke = vi.fn(async () => 'origin-request');
      class Channel<T> {
        constructor(public onmessage: (message: T) => void = () => {}) {}
      }
      window.__TAURI__ = nativeTauriFixture({ core: { Channel, invoke } });
      const target = { threadId: 7, namespaceId: 0, originSeq: 79 };
      const next = vi.fn();
      const subscription = TestBed.inject(PLATFORM)
        .historyInterval.observeOrigin(target, new AbortController().signal, 42)
        .subscribe(next);
      expect(invoke).toHaveBeenCalledExactlyOnceWith(
        'native_message_quote_origin_observe',
        { ...target, userId: 42, events: expect.any(Channel) },
      );
      expect(next).not.toHaveBeenCalled();
      subscription.unsubscribe();
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenLastCalledWith(
          'native_message_history_cancel',
          { requestId: 'origin-request' },
        ),
      );
    },
  );

  it('forwards matching origin IPC events until transport failure', async () => {
    let emit: (event: NativeIntervalEvent) => void = () => {};
    const next = vi.fn();
    const error = vi.fn();
    const cancel = vi.fn(async () => {});
    nativeGapInterval(
      { threadId: 7, namespaceId: 0, originSeq: 79 },
      new AbortController().signal,
      async (receive) => {
        emit = receive;
        return 'reference-id';
      },
      cancel,
    ).subscribe({ next, error });
    await Promise.resolve();
    const frame: NativeIntervalEvent = {
      state: 'quoteOrigin',
      thread_id: 7,
      namespace_id: 0,
      origin_seq: 79,
    };
    emit({ ...frame, namespace_id: 1 });
    emit({ ...frame, origin_seq: 80 });
    emit({ ...frame, thread_id: 8 });
    expect(next).not.toHaveBeenCalled();
    emit(frame);
    emit(frame);
    emit({ state: 'failed', reason: 'closed' });
    emit(frame);
    expect(next).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledExactlyOnceWith(new Error('closed'));
    expect(cancel).toHaveBeenCalledExactlyOnceWith('reference-id');
  });

  it('reports a missing native channel through the subscription without starting Rust work', async () => {
    host('desktop');
    const invoke = vi.fn(async () => 'request');
    const bridge = nativeTauriFixture({ core: { invoke } });
    Reflect.deleteProperty(bridge.core, 'Channel');
    window.__TAURI__ = bridge;
    const error = vi.fn();
    TestBed.inject(PLATFORM)
      .historyInterval.observe(bounds, new AbortController().signal, 42)
      .subscribe({ error });
    await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
    expect(error.mock.calls[0][0]).toMatchObject({
      message: 'Tauri.core.Channel bridge is unavailable',
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['binding', 'session'] as const)(
    'captures admission and combines %s cancellation before unified delegation',
    (cancel) => {
      const binding = new AbortController();
      const session = new AbortController();
      const scope = { signal: session.signal };
      const capture = vi.fn(() => scope);
      const assertCurrent = vi.fn();
      const observe = vi
        .spyOn(browserHistoryInterval, 'observe')
        .mockReturnValue(EMPTY);
      TestBed.configureTestingModule({
        providers: [
          {
            provide: SessionLifecycleService,
            useValue: { capture, assertCurrent },
          },
          {
            provide: SessionStateService,
            useValue: { account: () => ({ userId: 42 }) },
          },
        ],
      });
      const service = TestBed.inject(GapIntervalService);
      expect(service.observe(bounds, binding.signal)).toBe(EMPTY);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(assertCurrent).toHaveBeenCalledExactlyOnceWith(scope);
      const call = observe.mock.calls[0];
      expect(call[0]).toBe(bounds);
      expect(call[2]).toBe(42);
      expect(call[1].aborted).toBe(false);
      (cancel === 'binding' ? binding : session).abort();
      expect(call[1].aborted).toBe(true);
      // The service retains the live proxy, not a captured adapter.
      host('desktop');
      const nativeObserve = vi
        .spyOn(nativeHistoryInterval, 'observe')
        .mockReturnValue(EMPTY);
      service.observe(bounds, binding.signal);
      expect(nativeObserve).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects missing account or stale admission without opening an interval', () => {
    const assertCurrent = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SessionLifecycleService,
          useValue: {
            capture: () => ({ signal: new AbortController().signal }),
            assertCurrent,
          },
        },
        { provide: SessionStateService, useValue: { account: () => null } },
      ],
    });
    const observe = vi.spyOn(browserHistoryInterval, 'observe');
    const service = TestBed.inject(GapIntervalService);
    expect(() => service.observe(bounds, new AbortController().signal)).toThrow(
      'admitted account',
    );
    assertCurrent.mockImplementation(() => {
      throw new Error('stale admission');
    });
    expect(() => service.observe(bounds, new AbortController().signal)).toThrow(
      'stale admission',
    );
    expect(observe).not.toHaveBeenCalled();
  });
});
