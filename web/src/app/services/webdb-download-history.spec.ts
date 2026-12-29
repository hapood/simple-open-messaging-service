import type { ClientStorage } from './client-storage';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { TestBed } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserDownloadHistoryStorage,
  type StoredDownloadRecord,
} from './download-history-storage';
import { NativeCommitEventsService } from './native-commit-events.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { NativeClientStorage } from './native-client-storage';
import { AccountCacheEndedError } from './client-storage.types';
import { BrowserClientStorage } from './browser-client-storage';
import { createSessionCacheDescriptor } from './session/session-identity';

class BrowserHistoryHarness extends BrowserClientStorage {
  private readonly session = createSessionCacheDescriptor();
  /** Honest browser admission: bind the login identity, then open its cache. */
  async admit(): Promise<void> {
    this.bindSessionCache(this.session);
    await this.openForUser();
  }
}

class NativeHistoryHarness extends NativeClientStorage {
  readonly session = createSessionCacheDescriptor();
  /** Honest native admission: openSession verifies the Rust account-state owner over IPC. */
  admit(): Promise<void> {
    return this.openSession(this.session.id);
  }
}

const record: StoredDownloadRecord = {
  id: 'download-1',
  threadId: 7,
  path: '/remote/file',
  filename: 'file.txt',
  mimeType: 'text/plain',
  phase: 'completed',
  error: null,
  destination: '/saved/file.txt',
  loaded: 12,
  total: 12,
};

describe('platform-owned download history storage', () => {
  const originalTauri = window.__TAURI__;
  const originalInternals = window.__TAURI_INTERNALS__;
  const stores: ClientStorage[] = [];
  const invoke = vi.fn();

  beforeEach(() => {
    invoke.mockReset().mockResolvedValue(undefined);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    TestBed.configureTestingModule({
      providers: [
        { provide: NativeCommitEventsService, useValue: { committed$: EMPTY } },
        { provide: SessionLifecycleService, useValue: { invalidated$: EMPTY } },
      ],
    });
  });

  afterEach(async () => {
    for (const storage of stores.splice(0)) await storage.close();
    window.__TAURI__ = originalTauri;
    window.__TAURI_INTERNALS__ = originalInternals;
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  async function native(): Promise<NativeHistoryHarness> {
    const storage = TestBed.runInInjectionContext(
      () => new NativeHistoryHarness(TestBed.inject(SessionLifecycleService)),
    );
    // Rust owns admission; the mock answers the account-state owner check.
    invoke.mockImplementation((command: string) =>
      command === 'native_db_initialize_account_state'
        ? Promise.resolve(storage.session.id)
        : Promise.resolve(undefined),
    );
    await storage.admit();
    // Decouple admission setup from behavior assertions below.
    invoke.mockClear();
    stores.push(storage);
    return storage;
  }

  it('keeps browser CRUD browser-only even with native globals present', async () => {
    window.__TAURI_INTERNALS__ = {};
    const worker = vi.fn(() => null);
    const storage = new BrowserHistoryHarness(worker);
    stores.push(storage);
    await storage.admit();
    await storage.clearDownloadRecords(false);
    await storage.putDownloadRecord(record);
    expect(await storage.downloadRecords()).toEqual([record]);
    await storage.removeDownloadRecord(record.id, true);
    expect(await storage.downloadRecords()).toEqual([]);
    await storage.putDownloadRecord(record);
    expect(await storage.clearDownloadRecords(true)).toBeUndefined();
    expect(await storage.downloadRecords()).toEqual([]);
    await expect(storage.openDownloadRecord(record.id)).rejects.toThrow(
      'browser downloads are opened by the browser',
    );
    expect(invoke).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
  });

  it('overrides all five native operations without browser storage or worker creation', async () => {
    delete window.__TAURI_INTERNALS__;
    const open = vi.spyOn(indexedDB, 'open');
    const historyOpen = vi.spyOn(BrowserDownloadHistoryStorage, 'open');
    const worker = vi.spyOn(window, 'Worker');
    const storage = await native();
    invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce([record]);
    await storage.putDownloadRecord(record);
    expect(await storage.downloadRecords()).toEqual([record]);
    await storage.removeDownloadRecord(record.id);
    await storage.removeDownloadRecord(record.id, true);
    await storage.clearDownloadRecords(false);
    await storage.clearDownloadRecords(true);
    await storage.openDownloadRecord(record.id);
    expect(invoke.mock.calls).toEqual([
      ['native_download_put', { record }],
      ['native_download_list', undefined],
      ['native_download_remove', { id: record.id, deleteFile: false }],
      ['native_download_remove', { id: record.id, deleteFile: true }],
      ['native_download_clear', { deleteFiles: false }],
      ['native_download_clear', { deleteFiles: true }],
      ['native_download_open', { id: record.id }],
    ]);
    expect(open).not.toHaveBeenCalled();
    expect(historyOpen).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
  });

  it('preserves native errors without falling back to IndexedDB', async () => {
    const storage = await native();
    const open = vi.spyOn(indexedDB, 'open');
    const error = new Error('native cache work superseded');
    invoke.mockRejectedValue(error);
    await expect(storage.putDownloadRecord(record)).rejects.toBe(error);
    await expect(storage.downloadRecords()).rejects.toBe(error);
    await expect(storage.removeDownloadRecord(record.id)).rejects.toBe(error);
    await expect(storage.clearDownloadRecords(true)).rejects.toBe(error);
    await expect(storage.openDownloadRecord(record.id)).rejects.toBe(error);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['close', 'renderer'] as const)(
    'preserves admission-only fencing when %s ends during native await',
    async (end) => {
      const storage = await native();
      const lifetime = new AbortController();
      storage.bindAppDataLifetime(lifetime.signal);
      let resolve!: (rows: StoredDownloadRecord[]) => void;
      invoke.mockImplementationOnce(
        () =>
          new Promise<StoredDownloadRecord[]>((done) => {
            resolve = done;
          }),
      );
      const pending = storage.downloadRecords();
      if (end === 'close') await storage.close();
      else lifetime.abort();
      // Rust owns cancellation of admitted work. The renderer wrapper does not
      // add a post-await fence or rewrite the native completion/error.
      resolve([record]);
      expect(await pending).toEqual([record]);
      await expect(storage.putDownloadRecord(record)).rejects.toBeInstanceOf(
        AccountCacheEndedError,
      );
      await expect(storage.downloadRecords()).rejects.toBeInstanceOf(
        AccountCacheEndedError,
      );
      await expect(
        storage.removeDownloadRecord(record.id),
      ).rejects.toBeInstanceOf(AccountCacheEndedError);
      await expect(storage.clearDownloadRecords(true)).rejects.toBeInstanceOf(
        AccountCacheEndedError,
      );
      await expect(
        storage.openDownloadRecord(record.id),
      ).rejects.toBeInstanceOf(AccountCacheEndedError);
      expect(invoke).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects unadmitted browser operations before opening history', async () => {
    const storage = new BrowserHistoryHarness(() => null);
    stores.push(storage);
    const open = vi.spyOn(BrowserDownloadHistoryStorage, 'open');
    await expect(storage.putDownloadRecord(record)).rejects.toBeInstanceOf(
      AccountCacheEndedError,
    );
    await expect(storage.downloadRecords()).rejects.toBeInstanceOf(
      AccountCacheEndedError,
    );
    await expect(
      storage.removeDownloadRecord(record.id),
    ).rejects.toBeInstanceOf(AccountCacheEndedError);
    await expect(storage.clearDownloadRecords(false)).rejects.toBeInstanceOf(
      AccountCacheEndedError,
    );
    await expect(storage.openDownloadRecord(record.id)).rejects.toBeInstanceOf(
      AccountCacheEndedError,
    );
    expect(open).not.toHaveBeenCalled();
  });
});
