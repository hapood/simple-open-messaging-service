import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { PLATFORM, type PlatformBridge } from '../platform-bridge';
import {
  NativeEventTransport,
  type NativeEventCapability,
} from '../native-event.transport';
import { RustChannelSseTransport } from '../rust-channel-sse.transport';
import { WorkerSseTransport } from '../worker-sse.transport';
import { RealtimeTransport, type RealtimeSink } from '../realtime-transport';
import { REALTIME_TRANSPORT_FACTORY } from '../realtime-transport.provider';
import { PLATFORM_PROVIDERS } from './platform-providers';
import { BrowserSessionService } from './browser-session.service';
import { STATE_FEED_WORKER_FACTORY } from './browser-storage-worker.provider';
import { WebsocketService } from '../websocket.service';
import { SessionLifecycleService } from '../session-lifecycle.service';
import { SessionStateService } from '../session-state.service';
import { NativeCommitEventsService } from '../native-commit-events.service';
import type { RealtimeTransportFactory } from './realtime-composition';

import { parseLoginSessionId } from '../session/session-identity';

const LOGIN = parseLoginSessionId('d91f007f-10c4-410f-a837-65ba4edff6b5');
const NEXT = parseLoginSessionId('1c19d615-4296-495a-94d7-f2cf9670991e');
function sink(): RealtimeSink {
  return {
    onEvent: vi.fn(),
    onState: vi.fn(),
    onReconnect: vi.fn(),
    onForceLogout: vi.fn(),
    onReconnectIn: vi.fn(),
  };
}
function fcm(): NativeEventCapability {
  return {
    getConnState: vi.fn(() => 'closed'),
    replayHello: vi.fn(),
    retryNow: vi.fn(),
    forceReconnect: vi.fn(),
  };
}
class RecordingTransport extends RealtimeTransport {
  override start = vi.fn();
  override stop = vi.fn();
  override retryNow = vi.fn();
  override forceReconnect = vi.fn();
}

describe('realtime platform composition', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    window.__SOMS_EVENT__ = undefined;
    window.__SOMS_CONN_STATE__ = undefined;
    window.__SOMS_RECONNECT_IN__ = undefined;
  });

  it.each(['browser', 'desktop', 'android'] as const)(
    'selects %s passively through the shared assembly',
    (kind) => {
      const capability = fcm();
      const forbidden = vi.fn(() => {
        throw new Error('eager dependency');
      });
      const host: Pick<PlatformBridge, 'kind'> & {
        fcm: NativeEventCapability;
      } = { kind, fcm: capability };
      TestBed.configureTestingModule({
        providers: [
          { provide: PLATFORM, useValue: host },
          { provide: BrowserSessionService, useFactory: forbidden },
          { provide: STATE_FEED_WORKER_FACTORY, useFactory: forbidden },
        ],
      });
      const factory = TestBed.inject(REALTIME_TRANSPORT_FACTORY);
      expect(factory).toBe(TestBed.inject(REALTIME_TRANSPORT_FACTORY));
      expect(factory).toBe(
        TestBed.inject(PLATFORM_PROVIDERS).realtimeTransportFactory,
      );
      const callbacks = sink();
      const transport = factory(callbacks, LOGIN);
      const expected = {
        browser: WorkerSseTransport,
        desktop: RustChannelSseTransport,
        android: NativeEventTransport,
      };
      expect(transport).toBeInstanceOf(expected[kind]);
      expect(forbidden).not.toHaveBeenCalled();
      expect(capability.getConnState).not.toHaveBeenCalled();
      expect(capability.replayHello).not.toHaveBeenCalled();
      expect(callbacks.onState).not.toHaveBeenCalled();
      expect(window.__SOMS_EVENT__).toBeUndefined();
    },
  );

  it('reads the live host per creation but captures Android capability and login', () => {
    const original = fcm();
    const replacement = fcm();
    const host: { kind: PlatformBridge['kind']; fcm: NativeEventCapability } = {
      kind: 'browser',
      fcm: original,
    };
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM, useValue: host }],
    });
    const factory = TestBed.inject(REALTIME_TRANSPORT_FACTORY);
    expect(factory(sink(), null)).toBeInstanceOf(WorkerSseTransport);
    host.kind = 'android';
    const callbacks = sink();
    const transport = factory(callbacks, LOGIN);
    host.fcm = replacement;
    host.kind = 'desktop';
    expect(factory(sink(), NEXT)).toBeInstanceOf(RustChannelSseTransport);
    transport.start();
    transport.retryNow();
    transport.forceReconnect();
    expect(original.getConnState).toHaveBeenCalledTimes(1);
    expect(original.retryNow).toHaveBeenCalledTimes(1);
    expect(original.forceReconnect).toHaveBeenCalledTimes(1);
    expect(replacement.getConnState).not.toHaveBeenCalled();
    const message = {
      event: 'TEST',
      status: 0,
      message: '',
      loginSessionId: LOGIN,
    };
    window.__SOMS_EVENT__?.({ ...message, loginSessionId: NEXT });
    window.__SOMS_EVENT__?.(message);
    expect(callbacks.onEvent).toHaveBeenCalledExactlyOnceWith(message);
    transport.stop();
  });

  it('honors a factory override and fences every callback to its captured session', () => {
    const creations: {
      sink: RealtimeSink;
      sessionId: string | null;
      transport: RecordingTransport;
    }[] = [];
    const factory: RealtimeTransportFactory = (callbacks, sessionId) => {
      const transport = new RecordingTransport(callbacks);
      creations.push({ sink: callbacks, sessionId, transport });
      return transport;
    };
    const publish = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PLATFORM,
          useFactory: () => {
            throw new Error('platform should not resolve');
          },
        },
        { provide: REALTIME_TRANSPORT_FACTORY, useValue: factory },
        { provide: SessionStateService, useValue: { isLoggedIn: () => true } },
        { provide: NativeCommitEventsService, useValue: { publish } },
      ],
    });
    const lifecycle = TestBed.inject(SessionLifecycleService);
    lifecycle.bindSession(LOGIN);
    const service = TestBed.inject(WebsocketService);
    expect(TestBed.inject(REALTIME_TRANSPORT_FACTORY)).toBe(factory);
    expect(creations[0].sessionId).toBe(LOGIN);
    expect(creations[0].transport.start).not.toHaveBeenCalled();
    service.connect();
    service.retryNow();
    service.refreshHandshake();
    expect(creations[0].transport.start).toHaveBeenCalledTimes(1);
    expect(creations[0].transport.retryNow).toHaveBeenCalledTimes(1);
    expect(creations[0].transport.forceReconnect).toHaveBeenCalledTimes(1);
    const reconnect = vi.fn();
    const logout = vi.fn();
    service.reconnect$.subscribe(reconnect);
    service.forcedLogout$.subscribe(logout);
    lifecycle.invalidateSession();
    lifecycle.bindSession(NEXT);
    service.connect();
    expect(creations).toHaveLength(2);
    expect(creations[1].sessionId).toBe(NEXT);
    const old = creations[0].sink;
    old.onEvent({ event: 'TEST', status: 0, message: '' });
    old.onState('open');
    old.onReconnect();
    old.onForceLogout('stale');
    old.onReconnectIn(5000);
    expect(publish).not.toHaveBeenCalled();
    expect(service.state()).toBe('closed');
    expect(service.reconnectIn()).toBeNull();
    expect(reconnect).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
    const current = creations[1].sink;
    const message = { event: 'TEST', status: 0, message: '' };
    current.onEvent(message);
    current.onState('reconnecting');
    current.onReconnect();
    current.onReconnectIn(5000);
    expect(publish).toHaveBeenCalledExactlyOnceWith(message);
    expect(service.state()).toBe('reconnecting');
    expect(service.reconnectIn()).toBe(5000);
    expect(reconnect).toHaveBeenCalledTimes(1);
    current.onForceLogout('current');
    expect(logout).toHaveBeenCalledExactlyOnceWith('current');
    expect(creations[1].transport.stop).toHaveBeenCalledTimes(1);
  });
});
