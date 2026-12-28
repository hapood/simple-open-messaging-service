import type { ClientStorage } from './client-storage';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { TestBed } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserSendOutboxStorage,
  type StoredSendTask,
} from './send-outbox-storage';
import { NativeCommitEventsService } from './native-commit-events.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { NativeClientStorage } from './native-client-storage';
import { AccountCacheEndedError } from './client-storage.types';
import { BrowserClientStorage } from './browser-client-storage';
import { createSessionCacheDescriptor } from './session/session-identity';

class BrowserSendHarness extends BrowserClientStorage {
  admit(): void {
    this.bindSessionCache(createSessionCacheDescriptor());
    this.activateBinding();
  }
  retire(): void {
    this.retireBinding();
  }
}

class NativeSendHarness extends NativeClientStorage {
  admit(): void {
    this.bindSessionCache(createSessionCacheDescriptor());
    this.activateBinding();
  }
  retire(): void {
    this.retireBinding();
  }
}

const task: StoredSendTask = {
  clientMessageId: 'pending-1',
  threadId: 7,
  item: { type: 'PURE_TEXT', content: 'hello' },
};
const file = {
  partId: 'part-1',
  path: 'content://original/path',
  name: 'photo.png',
  mimeType: 'image/png',
  size: 12,
};
const invalidTasks: StoredSendTask[] = [
  { ...task, item: { type: 'FILE', file: { ...file, path: '' } } },
  {
    ...task,
    item: { type: 'GALLERY', files: [{ ...file, path: '', intent: 'IMAGE' }] },
  },
];
const blobFile = { ...file, blob: new Blob(['bytes']) };
invalidTasks.push(
  { ...task, item: { type: 'IMAGE', file: blobFile } },
  {
    ...task,
    item: { type: 'GALLERY', files: [{ ...blobFile, intent: 'IMAGE' }] },
  },
);

function operations(storage: ClientStorage): (() => Promise<unknown>)[] {
  return [
    () => storage.enqueuePendingSend(task),
    () => storage.pendingSend(task.clientMessageId),
    () => storage.pendingSends(),
    () => storage.removePendingSend(task.clientMessageId),
    () => storage.clearPendingSends(),
  ];
}

describe('platform-owned pending-send persistence', () => {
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

  function make(platform: 'browser' | 'native', admitted = true) {
    const storage =
      platform === 'native'
        ? TestBed.runInInjectionContext(
            () =>
              new NativeSendHarness(TestBed.inject(SessionLifecycleService)),
          )
        : new BrowserSendHarness(() => null);
    storage.bindSessionCache(createSessionCacheDescriptor());
    if (admitted) storage.admit();
    stores.push(storage);
    return storage;
  }

  it('keeps browser CRUD and durable metadata browser-only with native globals present', async () => {
    window.__TAURI_INTERNALS__ = {};
    const worker = vi.spyOn(window, 'Worker');
    const storage = make('browser');
    const gallery: StoredSendTask = {
      ...task,
      item: { type: 'GALLERY', files: [{ ...file, intent: 'IMAGE' }] },
    };
    await storage.clearPendingSends();
    expect(await storage.pendingSend('missing')).toBeNull();
    await storage.enqueuePendingSend(gallery);
    expect(await storage.pendingSend(task.clientMessageId)).toEqual(gallery);
    expect(await storage.pendingSends()).toEqual([gallery]);
    await expect(storage.enqueuePendingSend(gallery)).rejects.toMatchObject({
      name: 'ConstraintError',
    });
    await storage.close();
    storage.admit();
    expect(await storage.pendingSends()).toEqual([gallery]);
    await storage.removePendingSend(task.clientMessageId);
    expect(await storage.pendingSends()).toEqual([]);
    await storage.enqueuePendingSend(task);
    await storage.clearPendingSends();
    expect(await storage.pendingSends()).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
  });

  it('uses exact native IPC arguments and results without browser storage or workers', async () => {
    delete window.__TAURI_INTERNALS__;
    const open = vi.spyOn(indexedDB, 'open');
    const outbox = vi.spyOn(BrowserSendOutboxStorage, 'open');
    const worker = vi.spyOn(window, 'Worker');
    const storage = make('native');
    await storage.enqueuePendingSend(task);
    invoke
      .mockResolvedValueOnce(task)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([task]);
    expect(await storage.pendingSend(task.clientMessageId)).toBe(task);
    expect(await storage.pendingSend('missing')).toBeNull();
    expect(await storage.pendingSends()).toEqual([task]);
    await storage.removePendingSend(task.clientMessageId);
    await storage.clearPendingSends();
    expect(invoke.mock.calls).toEqual([
      ['native_send_enqueue', { task }],
      ['native_send_get', { clientMessageId: task.clientMessageId }],
      ['native_send_get', { clientMessageId: 'missing' }],
      ['native_send_list', undefined],
      ['native_send_remove', { clientMessageId: task.clientMessageId }],
      ['native_send_clear', undefined],
    ]);
    expect(open).not.toHaveBeenCalled();
    expect(outbox).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
  });

  it('propagates every native operation error without browser fallback', async () => {
    const storage = make('native');
    const open = vi.spyOn(indexedDB, 'open');
    const error = new Error('native cache work superseded');
    invoke.mockRejectedValue(error);
    for (const operation of operations(storage))
      await expect(operation()).rejects.toBe(error);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['browser', 'native'] as const)(
    'validates %s attachments before persistence',
    async (platform) => {
      const storage = make(platform);
      const open = vi.spyOn(BrowserSendOutboxStorage, 'open');
      for (const invalid of invalidTasks) {
        await expect(storage.enqueuePendingSend(invalid)).rejects.toThrow(
          'pending send requires attachment paths, not file bytes',
        );
      }
      expect(open).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  it.each(['browser', 'native'] as const)(
    'rejects unadmitted %s operations before validation or persistence',
    async (platform) => {
      const storage = make(platform, false);
      const open = vi.spyOn(indexedDB, 'open');
      for (const operation of operations(storage))
        await expect(operation()).rejects.toBeInstanceOf(
          AccountCacheEndedError,
        );
      await expect(
        storage.enqueuePendingSend(invalidTasks[0]),
      ).rejects.toBeInstanceOf(AccountCacheEndedError);
      expect(open).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  it.each(['close', 'renderer', 'binding'] as const)(
    'preserves admission-only native completion when %s ends',
    async (end) => {
      const storage = make('native');
      const lifetime = new AbortController();
      storage.bindAppDataLifetime(lifetime.signal);
      let resolve!: (rows: StoredSendTask[]) => void;
      invoke.mockImplementationOnce(
        () =>
          new Promise<StoredSendTask[]>((done) => {
            resolve = done;
          }),
      );
      const pending = storage.pendingSends();
      if (end === 'close') await storage.close();
      else if (end === 'renderer') lifetime.abort();
      else storage.retire();
      resolve([task]);
      expect(await pending).toEqual([task]);
      for (const operation of operations(storage))
        await expect(operation()).rejects.toBeInstanceOf(
          AccountCacheEndedError,
        );
      expect(invoke).toHaveBeenCalledTimes(1);
    },
  );

  it('preserves an in-flight native rejection across binding replacement', async () => {
    const storage = make('native');
    const error = new Error('Rust cancelled admitted work');
    let reject!: (error: Error) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    const pending = storage.enqueuePendingSend(task);
    const assertion = expect(pending).rejects.toBe(error);
    storage.retire();
    storage.admit();
    reject(error);
    await assertion;
    await storage.clearPendingSends();
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
