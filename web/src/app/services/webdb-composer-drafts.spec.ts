import type { ClientStorage } from './client-storage';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { TestBed } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountComposerDraft,
  AccountState,
} from '../../../../shared/account-state';
import { NativeCommitEventsService } from './native-commit-events.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { NativeClientStorage } from './native-client-storage';
import { AccountCacheEndedError } from './client-storage.types';
import { BrowserClientStorage } from './browser-client-storage';
import { createSessionCacheDescriptor } from './session/session-identity';

class NativeDraftHarness extends NativeClientStorage {
  admit(userId = '42'): void {
    this.currentUserId = userId;
    this.activateBinding();
  }
  retire(): void {
    this.retireBinding();
  }
}

const drafts: AccountComposerDraft[] = [
  { threadId: 7, html: '<p>Hello</p>', plainText: 'Hello', updatedAt: 123 },
  {
    threadId: 8,
    html: '',
    plainText: '',
    linkUrl: 'https://example.com',
    generationId: 'generation-1',
    generationExpiresAt: 456,
    generationTriggered: false,
    updatedAt: 234,
  },
];

const state: AccountState = {
  selfProfile: {
    id: 42,
    account: 'alice',
    isGroup: false,
    namespaceId: 1,
    profileRev: 3,
    isDeleted: false,
  },
  selfIdentity: { account: 'alice' },
  composerDrafts: [],
  threadFeedCursor: 12,
  stateFeedId: 13,
  stateFeedFullThrough: 11,
  stateFeedTarget: 14,
  profileNamespaceChangeEndId: 15,
  intentRequestEndId: '9007199254740999',
  intentRequestReadId: '9007199254740997',
  intentRequestOptimisticReadId: '9007199254740998',
};

describe('platform-owned composer-draft persistence', () => {
  const originalTauri = window.__TAURI__;
  const originalInternals = window.__TAURI_INTERNALS__;
  const stores: ClientStorage[] = [];
  const invoke = vi.fn();

  beforeEach(() => {
    invoke.mockReset().mockResolvedValue(undefined);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    delete window.__TAURI_INTERNALS__;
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

  function native(admitted = true): NativeDraftHarness {
    const storage = TestBed.runInInjectionContext(
      () => new NativeDraftHarness(TestBed.inject(SessionLifecycleService)),
    );
    storage.bindSessionCache(createSessionCacheDescriptor());
    if (admitted) storage.admit();
    stores.push(storage);
    return storage;
  }

  async function browser(): Promise<BrowserClientStorage> {
    const storage = new BrowserClientStorage(() => null);
    storage.bindSessionCache(createSessionCacheDescriptor());
    stores.push(storage);
    await storage.recreateForUser('42');
    return storage;
  }

  it('replaces browser drafts in transaction order while preserving all other fields despite native globals', async () => {
    const storage = await browser();
    const db = await storage.db();
    await db.put('accountState', state, 'account');
    window.__TAURI_INTERNALS__ = {};
    const worker = vi.spyOn(window, 'Worker');
    await storage.writeComposerDrafts(drafts);
    expect(await db.get('accountState', 'account')).toEqual({
      ...state,
      composerDrafts: drafts,
    });
    await Promise.all([
      storage.writeComposerDrafts([drafts[1]]),
      storage.writeComposerDrafts([]),
    ]);
    expect(await db.get('accountState', 'account')).toEqual(state);
    expect(invoke).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
  });

  it('rejects a missing browser account record rather than creating one', async () => {
    const storage = await browser();
    const db = await storage.db();
    await db.delete('accountState', 'account');
    window.__TAURI_INTERNALS__ = {};
    await expect(storage.writeComposerDrafts(drafts)).rejects.toThrow(
      'missing account state',
    );
    expect(await db.get('accountState', 'account')).toBeUndefined();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('sends exact native drafts and empty replacement without browser storage or workers', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    const worker = vi.spyOn(window, 'Worker');
    const storage = native();
    await expect(storage.writeComposerDrafts(drafts)).resolves.toBeUndefined();
    await storage.writeComposerDrafts([]);
    expect(invoke.mock.calls).toEqual([
      ['native_db_write_composer_drafts', { userId: 42, drafts }],
      ['native_db_write_composer_drafts', { userId: 42, drafts: [] }],
    ]);
    expect(open).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
  });

  it('propagates native errors without browser fallback', async () => {
    const storage = native();
    const open = vi.spyOn(indexedDB, 'open');
    const error = new Error('native draft write failed');
    invoke.mockRejectedValueOnce(error);
    await expect(storage.writeComposerDrafts(drafts)).rejects.toBe(error);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['browser', 'native'] as const)(
    'rejects unadmitted %s writes',
    async (platform) => {
      const storage =
        platform === 'native' ? native(false) : new BrowserClientStorage(() => null);
      if (platform === 'browser') stores.push(storage);
      const open = vi.spyOn(indexedDB, 'open');
      await expect(storage.writeComposerDrafts(drafts)).rejects.toBeInstanceOf(
        AccountCacheEndedError,
      );
      expect(open).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  it.each(['close', 'renderer', 'binding'] as const)(
    'preserves admitted native completion after %s ends',
    async (end) => {
      const storage = native();
      const lifetime = new AbortController();
      storage.bindAppDataLifetime(lifetime.signal);
      let resolve!: () => void;
      invoke.mockImplementationOnce(
        () =>
          new Promise<void>((done) => {
            resolve = done;
          }),
      );
      const pending = storage.writeComposerDrafts(drafts);
      if (end === 'close') await storage.close();
      else if (end === 'renderer') lifetime.abort();
      else storage.retire();
      resolve();
      await expect(pending).resolves.toBeUndefined();
      await expect(storage.writeComposerDrafts([])).rejects.toBeInstanceOf(
        AccountCacheEndedError,
      );
      expect(invoke.mock.calls).toEqual([
        ['native_db_write_composer_drafts', { userId: 42, drafts }],
      ]);
    },
  );

  it('dispatches in call order and preserves an in-flight rejection across account replacement', async () => {
    const storage = native();
    const error = new Error('Rust cancelled admitted work');
    let reject!: (error: Error) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise<void>((_done, fail) => {
          reject = fail;
        }),
    );
    const pending = storage.writeComposerDrafts(drafts);
    const assertion = expect(pending).rejects.toBe(error);
    storage.retire();
    storage.admit('43');
    await storage.writeComposerDrafts([]);
    reject(error);
    await assertion;
    expect(invoke.mock.calls).toEqual([
      ['native_db_write_composer_drafts', { userId: 42, drafts }],
      ['native_db_write_composer_drafts', { userId: 43, drafts: [] }],
    ]);
  });
});
