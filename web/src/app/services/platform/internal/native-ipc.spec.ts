import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  listenEvent,
  MissingNativeBridgeError,
  requireNativeChannel,
  tauriInvoke,
} from './native-ipc';
import { nativeTauriFixture } from './native-ipc.test-helper';

class Channel<T> {
  constructor(public onmessage: (message: T) => void = () => {}) {}
}

describe('required native IPC ports', () => {
  const original = window.__TAURI__;
  afterEach(() => {
    window.__TAURI__ = original;
    vi.restoreAllMocks();
  });

  it('does not install native globals or silently subscribe in a browser', async () => {
    delete window.__TAURI__;
    await expect(tauriInvoke('test')).rejects.toThrow(
      'Tauri bridge is unavailable',
    );
    await expect(listenEvent('test', vi.fn())).rejects.toBeInstanceOf(
      MissingNativeBridgeError,
    );
    expect(requireNativeChannel).toThrow('Tauri bridge is unavailable');
    expect(window.__TAURI__).toBeUndefined();
  });

  it.each(['core', 'event'] as const)(
    'reports a missing Tauri.%s module explicitly',
    async (module) => {
      const bridge = nativeTauriFixture();
      // Deliberately corrupt a complete fixture to model a broken native install.
      Reflect.deleteProperty(bridge, module);
      window.__TAURI__ = bridge;
      const pending =
        module === 'core' ? tauriInvoke('test') : listenEvent('test', vi.fn());
      await expect(pending).rejects.toThrow(
        `Tauri.${module} bridge is unavailable`,
      );
    },
  );

  it.each(['invoke', 'Channel'] as const)(
    'reports a missing core.%s method, not success',
    async (method) => {
      const bridge = nativeTauriFixture();
      Reflect.deleteProperty(bridge.core, method);
      window.__TAURI__ = bridge;
      if (method === 'invoke')
        await expect(tauriInvoke('test')).rejects.toThrow(
          'Tauri.core.invoke bridge is unavailable',
        );
      else
        expect(requireNativeChannel).toThrow(
          'Tauri.core.Channel bridge is unavailable',
        );
    },
  );

  it('requires callable event.listen and a real unlisten handle', async () => {
    const bridge = nativeTauriFixture();
    window.__TAURI__ = bridge;
    Reflect.deleteProperty(bridge.event, 'listen');
    await expect(listenEvent('test', vi.fn())).rejects.toThrow(
      'Tauri.event.listen bridge is unavailable',
    );
    Reflect.set(bridge.event, 'listen', async () => undefined);
    await expect(listenEvent('test', vi.fn())).rejects.toThrow(
      'Tauri.event.listen returned an invalid unlisten function',
    );
  });

  it('validates only the command port used and preserves its receiver', async () => {
    const invoke = vi.fn(async function (
      this: object,
      _cmd: string,
      _args?: Record<string, unknown>,
    ) {
      expect(this).toBe(bridge.core);
      return 42;
    });
    const bridge = nativeTauriFixture({ core: { invoke } });
    Reflect.deleteProperty(bridge, 'event');
    Reflect.deleteProperty(bridge.core, 'Channel');
    window.__TAURI__ = bridge;
    await expect(tauriInvoke<number>('answer', { value: 1 })).resolves.toBe(42);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('answer', { value: 1 });
    await expect(listenEvent('test', vi.fn())).rejects.toThrow('Tauri.event');
    expect(requireNativeChannel).toThrow('Tauri.core.Channel');
  });

  it('forwards event payloads and the native release handle without requiring core', async () => {
    const unlisten = vi.fn();
    const receive = vi.fn();
    const bridge = nativeTauriFixture({
      event: {
        listen: async function (event, handler) {
          expect(this).toBe(bridge.event);
          expect(event).toBe('test');
          handler({ payload: { count: 3 } });
          return unlisten;
        },
      },
    });
    Reflect.deleteProperty(bridge, 'core');
    window.__TAURI__ = bridge;
    expect(await listenEvent<{ count: number }>('test', receive)).toBe(
      unlisten,
    );
    expect(receive).toHaveBeenCalledExactlyOnceWith({ payload: { count: 3 } });
  });

  it('constructs the native channel without requiring invoke or event', () => {
    const bridge = nativeTauriFixture({ core: { Channel } });
    Reflect.deleteProperty(bridge.core, 'invoke');
    Reflect.deleteProperty(bridge, 'event');
    window.__TAURI__ = bridge;
    const receive = vi.fn();
    const NativeChannel = requireNativeChannel();
    new NativeChannel<string>(receive).onmessage('message');
    expect(receive).toHaveBeenCalledExactlyOnceWith('message');
  });

  it('preserves synchronous and asynchronous IPC errors as rejected operations', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error('native rejected command');
    const invoke = vi.fn(async () => {
      throw failure;
    });
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    await expect(tauriInvoke('test')).rejects.toBe(failure);
    invoke.mockImplementation(() => {
      throw failure;
    });
    await expect(tauriInvoke('test')).rejects.toBe(failure);
  });
});
