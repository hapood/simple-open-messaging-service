import { RustChannelSseTransport } from './rust-channel-sse.transport';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';

const loginSessionId = '11111111-1111-4111-8111-111111111111';
const otherLogin = '22222222-2222-4222-8222-222222222222';
const message = { event: 'TEST', status: 0, message: '', loginSessionId };
type Listener = (event: { payload: unknown }) => void;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

describe('RustChannelSseTransport', () => {
  let transport: RustChannelSseTransport;
  function setup(
    desktop = true,
    registration?: Promise<void>,
    attach?: Promise<void>,
  ) {
    const callbacks = {
      onState: vi.fn(),
      onEvent: vi.fn(),
      onReconnect: vi.fn(),
      onReconnectIn: vi.fn(),
      onForceLogout: vi.fn(),
    };
    const listeners: Listener[] = [];
    const unlisten = vi.fn();
    const listen = vi.fn(async (name: string, callback: Listener) => {
      listeners.push(callback);
      if (registration) await registration;
      return unlisten;
    });
    const attachments: Record<string, unknown>[] = [];
    const invoke = vi.fn(
      async (command: string, args?: Record<string, unknown>) => {
        if (command === 'realtime_attach') {
          attachments.push(args!);
          if (attachments.length === 1) await attach;
        }
      },
    );
    window.__TAURI_INTERNALS__ = {};
    window.__TAURI__ = nativeTauriFixture({
      core: { invoke },
      event: { listen },
    });
    transport = new RustChannelSseTransport(callbacks, loginSessionId, desktop);
    async function start() {
      const index = attachments.length;
      transport.start();
      await vi.waitFor(() => expect(attachments).toHaveLength(index + 1));
      expect(listen).toHaveBeenCalledWith(
        'soms-realtime',
        expect.any(Function),
      );
      const owner = attachments[index];
      expect(owner).toEqual({
        loginSessionId,
        attachmentId: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        ),
      });
      const listener = listeners[index];
      const emit = (kind: string, value: unknown, ids = owner) => {
        const fields = kind === 'state' ? { state: value }
          : kind === 'reconnect-in' ? { milliseconds: value }
          : typeof value === 'object' ? value : null;
        listener({ payload: { ...fields, ...ids, kind } });
      };
      return { owner, emit };
    }
    return { start, callbacks, invoke, listen, unlisten, attachments };
  }

  afterEach(() => {
    transport.stop();
    delete window.__TAURI__;
    delete window.__TAURI_INTERNALS__;
  });

  it('reports closed without attaching when registration fails', async () => {
    const { callbacks, listen, attachments } = setup();
    listen.mockRejectedValueOnce(new Error('unavailable'));
    transport.start();
    await vi.waitFor(() => expect(callbacks.onState).toHaveBeenCalledWith('closed'));
    expect(attachments).toEqual([]);
  });

  it('forwards native messages, state and explicit reconnect controls', async () => {
    const { start, callbacks } = setup();
    const { emit } = await start();
    emit('event', message);
    expect(callbacks.onEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...message, kind: 'event', attachmentId: expect.any(String) }));
    emit('state', 'open');
    emit('state', 'reconnecting');
    expect(callbacks.onState).toHaveBeenLastCalledWith('reconnecting');
    emit('reconnect-in', 8000);
    expect(callbacks.onReconnectIn).toHaveBeenLastCalledWith(8000);
    emit('reconnect-in', null);
    expect(callbacks.onReconnectIn).toHaveBeenLastCalledWith(null);
    emit('state', 'open');
    expect(callbacks.onState).toHaveBeenLastCalledWith('open');
    expect(callbacks.onReconnect).not.toHaveBeenCalled();
    emit('reconnect', null);
    expect(callbacks.onReconnect).toHaveBeenCalledOnce();
    emit('force-logout', { reason: 'device_revoke' });
    emit('force-logout', {});
    expect(callbacks.onForceLogout.mock.calls).toEqual([
      ['device_revoke'],
      [undefined],
    ]);
  });

  it.each([true, false])(
    'scopes retry and detach and only reports desktop network changes (desktop=%s)',
    async (desktop) => {
      const { start, invoke, listen, unlisten } = setup(desktop);
      const { owner } = await start();
      transport.start();
      transport.retryNow();
      expect(invoke).toHaveBeenCalledWith('realtime_retry', owner);
      expect(listen).toHaveBeenCalledOnce();
      expect(
        invoke.mock.calls.filter(([cmd]) => cmd === 'realtime_attach'),
      ).toHaveLength(1);
      expect(
        invoke.mock.calls.filter(([cmd]) => cmd === 'realtime_network'),
      ).toEqual(
        desktop
          ? [['realtime_network', { ...owner, online: navigator.onLine }]]
          : [],
      );
      invoke.mockClear();
      const online = vi
        .spyOn(navigator, 'onLine', 'get')
        .mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
      online.mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
      online.mockRestore();
      expect(invoke.mock.calls).toEqual(
        desktop
          ? [
              ['realtime_network', { ...owner, online: false }],
              ['realtime_network', { ...owner, online: true }],
            ]
          : [],
      );
      transport.stop();
      expect(unlisten).toHaveBeenCalledOnce();
      expect(invoke).toHaveBeenCalledWith('realtime_detach', owner);
      invoke.mockClear();
      window.dispatchEvent(new Event('offline'));
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  it('rejects stale envelopes, queued listeners and messages with the wrong login', async () => {
    const { start, callbacks } = setup(false);
    const old = await start();
    transport.stop();
    const current = await start();
    expect(current.owner['attachmentId']).not.toBe(old.owner['attachmentId']);
    vi.clearAllMocks();
    for (const ids of [
      old.owner,
      { ...current.owner, loginSessionId: otherLogin },
    ]) {
      current.emit('state', 'open', ids);
      current.emit('event', message, ids);
      current.emit('force-logout', {}, ids);
      current.emit('reconnect', null, ids);
      current.emit('reconnect-in', 500, ids);
    }
    old.emit('event', message);
    old.emit('force-logout', {}, current.owner);
    current.emit('event', message, { ...current.owner, loginSessionId: undefined });
    for (const callback of Object.values(callbacks))
      expect(callback).not.toHaveBeenCalled();
    current.emit('event', message);
    expect(callbacks.onEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...message, kind: 'event', attachmentId: expect.any(String) }));
  });

  it('disposes late registration without attaching', async () => {
    const registration = deferred();
    const { unlisten, attachments, listen } = setup(true, registration.promise);
    transport.start();
    await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce());
    transport.stop();
    registration.resolve();
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledOnce());
    expect(attachments).toEqual([]);
  });

  it('does not detach the successor when an earlier attach resolves late', async () => {
    const pending = deferred();
    const { start, invoke, callbacks } = setup(true, undefined, pending.promise);
    const old = await start();
    transport.stop();
    const current = await start();
    pending.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(invoke).toHaveBeenCalledWith('realtime_detach', old.owner);
    expect(invoke).not.toHaveBeenCalledWith('realtime_detach', current.owner);
    current.emit('event', message);
    expect(callbacks.onEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...message, kind: 'event', attachmentId: expect.any(String) }));
  });
});
