import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM } from './platform-bridge';
import { PreferenceStore } from './preference-store.service';
import { NativePreferenceStorage } from './native-preference-storage';

 describe('native preference persistence', () => {
  const original = window.__TAURI__;
  afterEach(() => { window.__TAURI__ = original; TestBed.resetTestingModule(); });

  it('selects native storage through injection without opening IndexedDB', async () => {
    const invoke = vi.fn().mockResolvedValue(null);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    const open = vi.spyOn(indexedDB, 'open');
    TestBed.configureTestingModule({ providers: [{ provide: PLATFORM, useValue: { kind: 'desktop' } }] });
    const store = TestBed.inject(PreferenceStore);
    await expect(store.getStrict('missing')).resolves.toBeUndefined();
    await store.set('theme', 'dark');
    await store.remove('theme');
    await store.close();
    expect(invoke.mock.calls).toEqual([
      ['native_db_get_preference', { key: 'missing' }],
      ['native_db_put_preference', { key: 'theme', value: 'dark' }],
      ['native_db_delete_preference', { key: 'theme' }],
    ]);
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('distinguishes strict failures from best-effort reads', async () => {
    const error = new Error('storage unavailable');
    window.__TAURI__ = nativeTauriFixture({ core: { invoke: vi.fn().mockRejectedValue(error) } });
    const storage = new NativePreferenceStorage();
    await expect(storage.getStrict('key')).rejects.toBe(error);
    await expect(storage.get('key')).resolves.toBeUndefined();
    await expect(storage.set('key', 1)).rejects.toBe(error);
  });
});
