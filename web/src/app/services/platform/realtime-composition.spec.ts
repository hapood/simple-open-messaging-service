import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { PLATFORM } from '../platform-bridge';
import { RustChannelSseTransport } from '../rust-channel-sse.transport';
import { WorkerSseTransport } from '../worker-sse.transport';
import { RealtimeTransport, type RealtimeCallbacks } from '../realtime-transport';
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
class RecordingTransport extends RealtimeTransport {
  override start = vi.fn();
  override stop = vi.fn();
  override retryNow = vi.fn();
}

describe('realtime platform composition', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it.each(['browser', 'desktop', 'android'] as const)(
    'selects %s passively through the shared assembly',
    (kind) => {
      const forbidden = vi.fn(() => {
        throw new Error('eager dependency');
      });
      TestBed.configureTestingModule({
        providers: [
          { provide: PLATFORM, useValue: { kind } },
          { provide: BrowserSessionService, useFactory: forbidden },
          { provide: STATE_FEED_WORKER_FACTORY, useFactory: forbidden },
        ],
      });
      const factory = TestBed.inject(REALTIME_TRANSPORT_FACTORY);
      expect(factory).toBe(TestBed.inject(REALTIME_TRANSPORT_FACTORY));
      expect(factory).toBe(
        TestBed.inject(PLATFORM_PROVIDERS).realtimeTransportFactory,
      );
      const callbacks = {
        onEvent: vi.fn(),
        onState: vi.fn(),
        onReconnect: vi.fn(),
        onForceLogout: vi.fn(),
        onReconnectIn: vi.fn(),
      };
      const transport = factory(callbacks, LOGIN);
      expect(transport).toBeInstanceOf(
        kind === 'browser' ? WorkerSseTransport : RustChannelSseTransport,
      );
      expect(forbidden).not.toHaveBeenCalled();
      expect(callbacks.onState).not.toHaveBeenCalled();
    },
  );

  it('waits for identity on the same work signal and fences every callback to its captured session', () => {
    const creations: {
      callbacks: RealtimeCallbacks;
      sessionId: string;
      transport: RecordingTransport;
    }[] = [];
    const factory: RealtimeTransportFactory = (callbacks, sessionId) => {
      const transport = new RecordingTransport(callbacks);
      creations.push({ callbacks: callbacks, sessionId, transport });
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
    const signal = lifecycle.capture().signal;
    const service = TestBed.inject(WebsocketService);
    expect(TestBed.inject(REALTIME_TRANSPORT_FACTORY)).toBe(factory);
    service.connect();
    expect(creations).toHaveLength(0);
    lifecycle.bindSession(LOGIN);
    expect(lifecycle.capture().signal).toBe(signal);
    expect(creations).toHaveLength(0);
    service.connect();
    service.retryNow();
    expect(creations).toHaveLength(1);
    expect(creations[0].sessionId).toBe(LOGIN);
    expect(creations[0].transport.start).toHaveBeenCalledTimes(1);
    expect(creations[0].transport.retryNow).toHaveBeenCalledTimes(1);
    const reconnect = vi.fn();
    const logout = vi.fn();
    service.reconnect$.subscribe(reconnect);
    service.forcedLogout$.subscribe(logout);
    lifecycle.invalidateSession();
    lifecycle.bindSession(NEXT);
    service.connect();
    expect(creations).toHaveLength(2);
    expect(creations[1].sessionId).toBe(NEXT);
    const old = creations[0].callbacks;
    old.onEvent({
      event: 'TEST',
      status: 0,
      message: '',
      loginSessionId: LOGIN,
    });
    old.onState('open');
    old.onReconnect();
    old.onForceLogout('stale');
    old.onReconnectIn(5000);
    expect(publish).not.toHaveBeenCalled();
    expect(service.state()).toBe('closed');
    expect(service.reconnectIn()).toBeNull();
    expect(reconnect).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
    const current = creations[1].callbacks;
    const message = {
      event: 'TEST',
      status: 0,
      message: '',
      loginSessionId: NEXT,
    };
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
