import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import type { Observable } from 'rxjs';
import { ConversationFeedCompletions } from './conversation/feed-completions.service';
import { NativeCommitEventsService } from './native-commit-events.service';
import { RustChannelSseTransport } from './rust-channel-sse.transport';
import { SessionLifecycleService } from './session-lifecycle.service';
import {
  parseLoginSessionId,
  SessionSupersededError,
  type LoginSessionId,
} from './session/session-identity';
import { ClientStorage } from './client-storage';
import { provideClientStorage } from './client-storage.provider';

const originalId = parseLoginSessionId('11111111-1111-4111-8111-111111111111');
const successorId = parseLoginSessionId('22222222-2222-4222-8222-222222222222');

/** Native IPC completions are a storage port, not an eager realtime/auth dependency. */
describe('native database completion port', () => {
  let storage: ClientStorage;
  let port: NativeCommitEventsService;
  let lifecycle: SessionLifecycleService;

  async function createRuntime(sessionId: LoginSessionId): Promise<void> {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), provideClientStorage()],
    });
    lifecycle = TestBed.inject(SessionLifecycleService);
    // Mirror the UUID admitted by the mocked native authority.
    lifecycle.bindSession(sessionId);
    storage = TestBed.inject(ClientStorage);
    port = TestBed.inject(NativeCommitEventsService);
    await storage.openSession(sessionId);
  }

  async function recreateForSuccessor(): Promise<void> {
    expect(() => lifecycle.bindSession(successorId)).toThrow(
      SessionSupersededError,
    );
    lifecycle.invalidateSession();
    // Invalidation permits a new session; recreate the injector to model a fresh host.
    await storage.close();
    TestBed.resetTestingModule();
    await createRuntime(successorId);
  }

  beforeEach(async () => {
    window.__TAURI_INTERNALS__ = {};
    window.__TAURI__ = nativeTauriFixture({
      core: { invoke: vi.fn(async (command: string) =>
        command === 'native_db_initialize_account_state' ? lifecycle.capture().sessionId : null,
      ) },
    });
    await createRuntime(originalId);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    TestBed.resetTestingModule();
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    Reflect.deleteProperty(window, '__TAURI__');
  });

  const cases = [
    [
      'LOCAL_MESSAGE_DB_COMMITTED',
      'messageDbCommitted$',
      { userId: 42, threadId: 9 },
    ],
    [
      'LOCAL_THREAD_FEED_COMMITTED',
      'threadFeedCommitted$',
      { userId: 42, feedId: 9 },
    ],
    ['LOCAL_STATE_FEED_COMMITTED', 'stateFeedCommitted$', { userId: 42 }],
    [
      'LOCAL_GROUP_META_COMMITTED',
      'groupMetaCommitted$',
      { userId: 42, threadIds: [9], patches: [] },
    ],
    [
      'LOCAL_TOMBSTONE_COMMITTED',
      'tombstoneCommitted$',
      { userId: 42, threadId: 9, tombstones: [] },
    ],
  ] as const;

  it.each(cases)(
    'maps %s once and rejects foreign and ended logins',
    (event, channel, data) => {
      const received = vi.fn();
      if (channel === 'threadFeedCommitted$')
        TestBed.inject(ConversationFeedCompletions).committed$.subscribe(
          received,
        );
      else {
        const events: Observable<unknown> = storage[channel];
        events.subscribe(received);
      }
      const publish = (payload: unknown, loginSessionId = originalId) =>
        port.publish({ event, status: 0, message: '', data: payload, loginSessionId });
      publish(data, successorId);
      expect(received).not.toHaveBeenCalled();
      publish(data);
      expect(received).toHaveBeenCalledOnce();
      lifecycle.invalidateSession();
      publish(data);
      expect(received).toHaveBeenCalledOnce();
    },
  );

  it.each(cases)(
    'rejects missing UUID and queued old %s after same-user fresh login',
    async (event, channel, data) => {
      await recreateForSuccessor();
      const received = vi.fn();
      if (channel === 'threadFeedCommitted$')
        TestBed.inject(ConversationFeedCompletions).committed$.subscribe(
          received,
        );
      else {
        const events: Observable<unknown> = storage[channel];
        events.subscribe(received);
      }
      const message = { event, status: 0, message: '', data };
      port.publish(message);
      port.publish({ ...message, loginSessionId: originalId });
      expect(received).not.toHaveBeenCalled();
      port.publish({ ...message, loginSessionId: successorId });
      expect(received).toHaveBeenCalledOnce();
    },
  );

  it.each(cases)(
    'delivers Android %s envelopes to storage without admitting an old same-user login',
    async (event, channel, data) => {
      await recreateForSuccessor();
      const received = vi.fn();
      if (channel === 'threadFeedCommitted$')
        TestBed.inject(ConversationFeedCompletions).committed$.subscribe(
          received,
        );
      else {
        const events: Observable<unknown> = storage[channel];
        events.subscribe(received);
      }
      let deliver!: (event: { payload: unknown }) => void;
      let owner: Record<string, unknown> | undefined;
      window.__TAURI__ = nativeTauriFixture({
        event: {
          listen: async (name, callback) => {
            if (name === 'soms-realtime') deliver = callback;
            return () => undefined;
          },
        },
        core: {
          invoke: async (command, args) => {
            if (command === 'realtime_attach') owner = args;
          },
        },
      });
      const transport = new RustChannelSseTransport(
        {
          onEvent: (message) => port.publish(message),
          onState: vi.fn(),
          onReconnect: vi.fn(),
          onForceLogout: vi.fn(),
          onReconnectIn: vi.fn(),
        },
        successorId,
        false,
      );
      transport.start();
      await vi.waitFor(() =>
        expect(owner?.['loginSessionId']).toBe(successorId),
      );
      const queued = {
        event,
        status: 0,
        message: 'native completion',
        data,
        loginSessionId: originalId,
      };
      deliver({ payload: { ...owner, kind: 'event', ...queued } });
      expect(received).not.toHaveBeenCalled();
      deliver({
        payload: {
          ...owner,
          kind: 'event',
          ...queued, loginSessionId: successorId,
        },
      });
      expect(received).toHaveBeenCalledOnce();
      transport.stop();
    },
  );

  it('does not relay server business events or replay completions into a new account', async () => {
    const message = {
      event: 'LOCAL_STATE_FEED_COMMITTED',
      status: 0,
      message: '',
      loginSessionId: originalId,
      data: { userId: 42 },
    };
    const received = vi.fn();
    port.publish(message);
    port.committed$.subscribe(received);
    expect(received).not.toHaveBeenCalled();
    port.publish({ ...message, event: 'HELLO' });
    expect(received).not.toHaveBeenCalled();
    const states = vi.fn();
    storage.stateFeedCommitted$.subscribe(states);
    await storage.close();
    port.publish(message);
    expect(states).not.toHaveBeenCalled();
    lifecycle.invalidateSession();
    lifecycle.bindSession(successorId);
    await storage.openSession(successorId);
    port.publish(message);
    expect(states).not.toHaveBeenCalled();
  });
});
