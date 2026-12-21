import { NativeAppStateStorage } from './native-app-state-storage';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import type { AppStateKeyValueStorage } from './app-state-storage';
import type { SessionStoreStorage } from './session/session-store';
import { expectTypeOf } from 'vitest';

describe('native app-state storage', () => {
  const originalTauri = window.__TAURI__;
  const originalInternals = window.__TAURI_INTERNALS__;

  afterEach(() => {
    window.__TAURI__ = originalTauri;
    window.__TAURI_INTERNALS__ = originalInternals;
  });

  it('exposes only key/value IPC, not browser lifecycle transactions', async () => {
    const invoke = vi.fn().mockResolvedValue(null);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    const open = vi.spyOn(indexedDB, 'open');
    const storage = new NativeAppStateStorage();
    expectTypeOf<NativeAppStateStorage>().toExtend<AppStateKeyValueStorage>();
    expectTypeOf<NativeAppStateStorage>().not.toExtend<SessionStoreStorage>();
    expect('readSnapshot' in storage).toBe(false);
    expect('update' in storage).toBe(false);

    await expect(storage.get('missing')).resolves.toBeUndefined();
    const checkpoint = {
      sessionId: 5,
      rev: 2,
      phase: 'prepared',
      token: 'fcm',
    };
    invoke.mockResolvedValueOnce(checkpoint);
    await expect(storage.get('pushRegistration:server')).resolves.toEqual(
      checkpoint,
    );
    await storage.set('pushRegistration:server', checkpoint);
    await storage.remove('pushRegistration:server');
    expect(invoke.mock.calls).toEqual([
      ['native_db_get_app_state', { key: 'missing' }],
      ['native_db_get_app_state', { key: 'pushRegistration:server' }],
      [
        'native_db_put_app_state',
        { key: 'pushRegistration:server', value: checkpoint },
      ],
      ['native_db_delete_app_state', { key: 'pushRegistration:server' }],
    ]);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([false, 0, ''])('preserves the stored value %j', async (value) => {
    window.__TAURI__ = nativeTauriFixture({ core: { invoke: vi.fn().mockResolvedValue(value) } });
    await expect(new NativeAppStateStorage().get('key')).resolves.toBe(value);
  });

  it('propagates storage errors rather than treating them as missing values', async () => {
    const failure = new Error('Native database unavailable');
    window.__TAURI__ = nativeTauriFixture({ core: { invoke: vi.fn().mockRejectedValue(failure) } });
    const open = vi.spyOn(indexedDB, 'open');
    const storage = new NativeAppStateStorage();
    await expect(storage.get('key')).rejects.toBe(failure);
    await expect(storage.set('key', 1)).rejects.toBe(failure);
    await expect(storage.remove('key')).rejects.toBe(failure);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    'schemaVersion',
    'lifecycleState',
    'sessionUuid',
    'sessionAccount',
    'forwardRecentThreads',
  ])('leaves the Rust rejection of %s unchanged', async (key) => {
    const failure = `app state key ${key} is owned by Rust`;
    const invoke = vi.fn().mockRejectedValue(failure);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    const open = vi.spyOn(indexedDB, 'open');
    const storage = new NativeAppStateStorage();
    await expect(storage.set(key, 'not permitted')).rejects.toBe(failure);
    await expect(storage.remove(key)).rejects.toBe(failure);
    expect(invoke.mock.calls).toEqual([
      ['native_db_put_app_state', { key, value: 'not permitted' }],
      ['native_db_delete_app_state', { key }],
    ]);
    expect(open).not.toHaveBeenCalled();
  });

  it('does not fall back to browser persistence when native IPC is unavailable', async () => {
    window.__TAURI__ = undefined;
    window.__TAURI_INTERNALS__ = undefined;
    const open = vi.spyOn(indexedDB, 'open');
    const storage = new NativeAppStateStorage();
    await expect(storage.get('key')).rejects.toThrow();
    await expect(storage.set('key', 1)).rejects.toThrow();
    await expect(storage.remove('key')).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
  });
});
