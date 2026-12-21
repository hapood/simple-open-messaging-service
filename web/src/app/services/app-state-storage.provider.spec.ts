import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { APP_STATE_STORAGE } from './app-state-storage.provider';
import { BrowserAppStateStorage } from './browser-app-state-storage';
import { NativeAppStateStorage } from './native-app-state-storage';
import { PLATFORM, type PlatformBridge } from './platform-bridge';
import { BrowserSessionService } from './platform/browser-session.service';
import { STATE_FEED_WORKER_FACTORY } from './platform/browser-storage-worker.provider';

describe('app-state storage platform composition', () => {
  const originalTauri = window.__TAURI__;

  afterEach(() => {
    window.__TAURI__ = originalTauri;
    TestBed.resetTestingModule();
  });

  it.each(['browser', 'desktop', 'android'] as const)(
    'selects %s key/value persistence once without starting browser authority',
    async (kind) => {
      const host: Pick<PlatformBridge, 'kind'> = { kind };
      const forbidden = vi.fn(() => {
        throw new Error('Unexpected browser authority');
      });
      const invoke = vi.fn().mockResolvedValue(null);
      window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
      const open = vi.spyOn(indexedDB, 'open');
      TestBed.configureTestingModule({
        providers: [
          { provide: PLATFORM, useValue: host },
          { provide: BrowserSessionService, useFactory: forbidden },
          { provide: STATE_FEED_WORKER_FACTORY, useFactory: forbidden },
        ],
      });
      const storage = TestBed.inject(APP_STATE_STORAGE);
      expect(storage).toBe(TestBed.inject(APP_STATE_STORAGE));
      expect(storage).toBeInstanceOf(
        kind === 'browser' ? BrowserAppStateStorage : NativeAppStateStorage,
      );
      expect(open).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
      if (kind !== 'browser') {
        await storage.get('pushRegistration:server');
        await storage.set('pushRegistration:server', { rev: 1 });
        await storage.remove('pushRegistration:server');
        expect(invoke.mock.calls).toEqual([
          ['native_db_get_app_state', { key: 'pushRegistration:server' }],
          [
            'native_db_put_app_state',
            { key: 'pushRegistration:server', value: { rev: 1 } },
          ],
          ['native_db_delete_app_state', { key: 'pushRegistration:server' }],
        ]);
      }
      expect(open).not.toHaveBeenCalled();
      expect(forbidden).not.toHaveBeenCalled();
    },
  );
});
