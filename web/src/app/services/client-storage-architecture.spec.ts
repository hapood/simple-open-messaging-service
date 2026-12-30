import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { EMPTY, Subject } from 'rxjs';
import { BrowserClientStorage } from './browser-client-storage';
import { NativeClientStorage } from './native-client-storage';
import { AccountCacheEndedError } from './client-storage.types';
import { NativeCommitEventsService } from './native-commit-events.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import {
  parseLoginSessionId,
  type LoginSessionId,
  SessionSupersededError,
} from './session/session-identity';

class NativeHarness extends NativeClientStorage {}

describe('peer client storage architecture', () => {
  const originalTauri = window.__TAURI__;
  const invoke = vi.fn();
  const invalidated = new Subject<void>();

  beforeEach(() => {
    invoke.mockReset().mockResolvedValue(undefined);
    window.__TAURI__ = nativeTauriFixture({
      core: {
        invoke,
        Channel: class<T> {
          constructor(public onmessage: (message: T) => void = () => {}) {}
        },
      },
    });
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

  function native(): { storage: NativeHarness; sessionId: LoginSessionId } {
    const sessionId = parseLoginSessionId(crypto.randomUUID());
    // Rust owns admission; the mock answers the account-state owner check.
    invoke.mockImplementation((command: string) =>
      command === 'native_db_initialize_account_state'
        ? Promise.resolve(sessionId)
        : Promise.resolve(undefined),
    );
    const storage = TestBed.runInInjectionContext(
      () => new NativeHarness(TestBed.inject(SessionLifecycleService)),
    );
    return { storage, sessionId };
  }

  it('native lifecycle never opens or deletes IndexedDB and is not a browser subclass', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    const remove = vi.spyOn(indexedDB, 'deleteDatabase');
    const { storage, sessionId } = native();
    expect(storage).not.toBeInstanceOf(BrowserClientStorage);
    await storage.openSession(sessionId);
    await storage.close();
    await storage.openSession(sessionId);
    await storage.closeAndDelete();
    expect(open).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenLastCalledWith('native_db_clear_user', undefined);
  });

  it('preserves the optional namespace checkpoint at the native adapter boundary', async () => {
    const { storage, sessionId } = native();
    await storage.openSession(sessionId);
    invoke.mockClear();
    invoke.mockResolvedValue([]);
    await storage.applyProfileNamespaceChanges([], 19);
    expect(invoke).toHaveBeenCalledWith(
      'native_db_apply_profile_namespace_changes',
      {
        items: [],
        checkpoint: 19,
      },
    );
    await storage.applyProfileNamespaceChanges([]);
    expect(invoke).toHaveBeenLastCalledWith(
      'native_db_apply_profile_namespace_changes',
      {
        items: [],
        checkpoint: null,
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
    const { storage, sessionId } = native();
    const opening = storage.openSession(sessionId);
    invalidated.next();
    complete?.();
    await expect(opening).rejects.toBeInstanceOf(SessionSupersededError);
    expect(storage.ready()).toBe(false);
    await storage.close();
  });

  const input = {
    threadId: 1,
    scan: null,
    messages: [],
    gaps: [],
    messageEndSeq: 0,
  };

  it('uses the login-bound SQLite page contract, including zero vs unknown head', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    const { storage, sessionId } = native();
    await storage.openSession(sessionId);
    invoke.mockClear();
    const ranges = [
      { threadId: 1, left: 1, right: 5, state: 'SERVER_PENDING' },
    ];
    const result = { messages: [], ranges };
    invoke
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(ranges)
      .mockResolvedValueOnce(result);
    expect(await storage.getMessageEndSeq(1)).toBeUndefined();
    expect(await storage.getMessageEndSeq(1)).toBe(0);
    expect(await storage.getMessageRanges(1)).toEqual(ranges);
    expect(await storage.commitMessagePage(input)).toEqual(result);
    for (const command of [
      'native_db_get_message_end_seq',
      'native_db_get_message_ranges',
    ])
      expect(invoke).toHaveBeenCalledWith(command, {
        sessionId,
        threadId: 1,
      });
    expect(invoke).toHaveBeenCalledWith('native_db_commit_message_page', {
      sessionId,
      input,
      registered: expect.anything(),
    });
    expect(open).not.toHaveBeenCalled();
    await storage.close();
  });

  it('cancels even before registration and rejects a retired read after same-user reopen', async () => {
    const { storage, sessionId } = native();
    await storage.openSession(sessionId);
    const controller = new AbortController();
    invoke.mockImplementationOnce(async (_cmd: string, args: { registered: { onmessage: (id: string) => void } }) => {
      controller.abort();
      args.registered.onmessage('page-id');
      return { messages: [], ranges: [] };
    });
    await expect(
      storage.commitMessagePage(input, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke).toHaveBeenLastCalledWith('native_message_history_cancel', {
      requestId: 'page-id',
    });
    const count = invoke.mock.calls.length;
    await expect(
      storage.commitMessagePage(input, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke).toHaveBeenCalledTimes(count);
    let complete: (() => void) | undefined;
    invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    const read = storage.getMessageEndSeq(1);
    await storage.close();
    await storage.openSession(sessionId);
    complete?.();
    await expect(read).rejects.toBeInstanceOf(AccountCacheEndedError);
    await storage.close();
  });
});
