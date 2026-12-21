import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { EMPTY, Subject } from 'rxjs';
import { BrowserClientStorage } from './browser-client-storage';
import { NativeClientStorage } from './native-client-storage';
import { ClientStorage } from './client-storage';
import { AccountCacheEndedError } from './client-storage.types';
import { NativeCommitEventsService } from './native-commit-events.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { createSessionCacheDescriptor } from './session/session-identity';

class NativeHarness extends NativeClientStorage {
  admit(): void {
    this.currentUserId = '42';
    this.activateBinding();
  }
}

describe('peer client storage architecture', () => {
  const originalTauri = window.__TAURI__;
  const invoke = vi.fn();
  const invalidated = new Subject<void>();

  beforeEach(() => {
    invoke.mockReset().mockResolvedValue(undefined);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    TestBed.configureTestingModule({
      providers: [
        { provide: NativeCommitEventsService, useValue: { committed$: EMPTY } },
        {
          provide: SessionLifecycleService,
          useValue: { invalidated$: invalidated },
        },
      ],
    });
  });

  afterEach(() => {
    window.__TAURI__ = originalTauri;
    TestBed.resetTestingModule();
  });

  function native(): NativeHarness {
    return TestBed.runInInjectionContext(
      () => new NativeHarness(TestBed.inject(SessionLifecycleService)),
    );
  }

  it('native lifecycle never opens or deletes IndexedDB and is not a browser subclass', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    const remove = vi.spyOn(indexedDB, 'deleteDatabase');
    const storage = native();
    const port: ClientStorage = storage;
    expect(storage).not.toBeInstanceOf(BrowserClientStorage);
    storage.bindSessionCache(createSessionCacheDescriptor());
    await port.openForUser('42');
    await port.close();
    await port.openExistingForUser('42');
    await port.recreateForUser('42');
    await port.closeAndDelete('42');
    expect(open).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenLastCalledWith('native_db_clear_user', {
      userId: 42,
    });
  });

  it('preserves the optional namespace checkpoint at the native adapter boundary', async () => {
    const storage = native();
    storage.admit();
    invoke.mockResolvedValue([]);
    await storage.applyProfileNamespaceChanges([], 19);
    expect(invoke).toHaveBeenCalledWith(
      'native_db_apply_profile_namespace_changes',
      {
        userId: 42,
        items: [],
        checkpoint: 19,
      },
    );
    await storage.close();
  });

  it('does not publish readiness from an initialization retired while IPC was pending', async () => {
    let complete: (() => void) | undefined;
    invoke.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    const storage = native();
    const opening = storage.openExistingForUser('42');
    invalidated.next();
    complete?.();
    await expect(opening).rejects.toBeInstanceOf(AccountCacheEndedError);
    expect(storage.ready()).toBe(false);
    await storage.close();
  });

  it('rejects browser executor-only message commits instead of falling back to IndexedDB', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    const storage = native();
    storage.admit();
    await expect(
      storage.commitBrowserMessagePage({
        threadId: 1,
        scan: null,
        messages: [],
        gaps: [],
      }),
    ).rejects.toThrow('Rust source walker');
    expect(open).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    await storage.close();
  });
});
