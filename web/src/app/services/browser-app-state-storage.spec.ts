import { deleteDB } from 'idb';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { BrowserAppStateStorage } from './browser-app-state-storage';
import { BrowserPreferenceStorage } from './preference-storage';

const DB_NAME = 'soms-client-preferences';

describe('browser app-state storage', () => {
  const preferences = new BrowserPreferenceStorage();
  let storage: BrowserAppStateStorage;

  beforeEach(async () => {
    await preferences.close();
    await deleteDB(DB_NAME);
    storage = new BrowserAppStateStorage();
  });

  afterEach(async () => {
    await preferences.close();
    await deleteDB(DB_NAME);
  });

  it('shares one connection with settings and reopens both stores after close', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    await Promise.all([
      storage.set('pushDeviceId', 'installation'),
      preferences.set('theme', 'dark'),
    ]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(await storage.get('schemaVersion')).toBe(1);
    expect(await preferences.getStrict('pushDeviceId')).toBeUndefined();
    expect(await storage.get('theme')).toBeUndefined();

    await preferences.close();
    expect(await new BrowserAppStateStorage().get('pushDeviceId')).toBe(
      'installation',
    );
    expect(await preferences.getStrict('theme')).toBe('dark');
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('uses browser persistence explicitly even when native globals are present', async () => {
    const originalTauri = window.__TAURI__;
    const originalInternals = window.__TAURI_INTERNALS__;
    const invoke = vi
      .fn()
      .mockRejectedValue(new Error('Unexpected native IPC'));
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    window.__TAURI_INTERNALS__ = {};
    try {
      await storage.set('pushDeviceId', 'browser');
      expect(await storage.get('pushDeviceId')).toBe('browser');
      await storage.update((state) =>
        state.set('lifecycleState', 'signed-out'),
      );
      expect((await storage.readSnapshot()).get('lifecycleState')).toBe(
        'signed-out',
      );
      await storage.remove('pushDeviceId');
      expect(await storage.get('pushDeviceId')).toBeUndefined();
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      window.__TAURI__ = originalTauri;
      window.__TAURI_INTERNALS__ = originalInternals;
    }
  });

  it('commits additions and removals together without changing an earlier snapshot', async () => {
    await storage.set('obsolete', true);
    const before = await storage.readSnapshot();
    const result = await storage.update((state) => {
      state.delete('obsolete');
      state.set('lifecycleState', 'active');
      state.set('sessionUuid', 'login');
      return 'committed';
    });
    expect(result).toBe('committed');
    expect(before).toEqual(
      new Map<string, unknown>([
        ['obsolete', true],
        ['schemaVersion', 1],
      ]),
    );
    expect(await storage.readSnapshot()).toEqual(
      new Map<string, unknown>([
        ['lifecycleState', 'active'],
        ['schemaVersion', 1],
        ['sessionUuid', 'login'],
      ]),
    );
  });

  it('rolls back callback failures and leaves later updates usable', async () => {
    await storage.set('lifecycleState', 'signed-out');
    const error = new Error('cancelled mutation');
    await expect(
      storage.update((state) => {
        state.set('lifecycleState', 'active');
        state.set('sessionUuid', 'discard');
        throw error;
      }),
    ).rejects.toBe(error);
    expect(await storage.get('lifecycleState')).toBe('signed-out');
    expect(await storage.get('sessionUuid')).toBeUndefined();
    await storage.update((state) => state.set('pushDeviceId', 'retained'));
    expect(await storage.get('pushDeviceId')).toBe('retained');
  });

  it('rolls back already queued deletes and writes when persistence fails', async () => {
    await storage.set('retained', true);
    const before = await storage.readSnapshot();
    await expect(
      storage.update((state) => {
        state.delete('retained');
        state.set('firstWrite', 'must roll back');
        state.set('uncloneable', () => undefined);
      }),
    ).rejects.toMatchObject({ name: 'DataCloneError' });
    expect(await storage.readSnapshot()).toEqual(before);
  });

  it('serializes concurrent mutations across instances and exposes coherent snapshots', async () => {
    await storage.update((state) => {
      state.set('revision', 0);
      state.set('boundRevision', 0);
    });
    const second = new BrowserAppStateStorage();
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        (index % 2 ? storage : second).update((state) => {
          const previous = state.get('revision');
          if (typeof previous !== 'number') throw new Error('Invalid revision');
          const next = previous + 1;
          state.set('revision', next);
          state.set('boundRevision', next);
          return next;
        }),
      ),
    );
    expect(results).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const snapshot = await second.readSnapshot();
    expect(snapshot.get('revision')).toBe(10);
    expect(snapshot.get('boundRevision')).toBe(10);
  });
});
