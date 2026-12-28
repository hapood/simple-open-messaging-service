import { provideZonelessChangeDetection } from '@angular/core';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { TestBed } from '@angular/core/testing';
import type { ConversationItem, Message } from './model';
import type { ProfileSnapshot } from './client-storage.types';
import { ClientStorage } from './client-storage';
import { parseLoginSessionId, SessionSupersededError } from './session/session-identity';
import { provideClientStorage } from './client-storage.provider';
import { SessionLifecycleService } from './session-lifecycle.service';
import { AppDataLifetime } from './app-data-lifetime.service';

describe('ClientStorage native SQLite routing', () => {
  const sessionId = parseLoginSessionId(crypto.randomUUID());
  let service: ClientStorage;
  let calls: Array<{
    cmd: string;
    args?: Record<string, unknown>;
  }>;
  let responses: Map<string, unknown>;

  function accountState() {
    return {
      schemaVersion: 1,
      selfProfile: null,
      selfIdentity: null,
      composerDrafts: [],
      threadFeedCursor: null,
      stateFeedId: null,
      stateFeedFullThrough: null,
      profileNamespaceChangeEndId: null,
      intentRequestEndId: null,
      intentRequestReadId: null,
      intentRequestOptimisticReadId: null,
    };
  }

  beforeEach(async () => {
    calls = [];
    responses = new Map([['native_db_initialize_account_state', sessionId]]);
    window.__TAURI_INTERNALS__ = {};
    window.__TAURI__ = nativeTauriFixture({
      core: {
        invoke: async (cmd, args) => {
          calls.push({ cmd, args });
          return responses.get(cmd) ?? null;
        },
      },
    });
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), provideClientStorage()],
    });
    service = TestBed.inject(ClientStorage);
    await service.openSession(sessionId);
  });

  afterEach(async () => {
    await service.close();
    window.__TAURI_INTERNALS__ = undefined;
    window.__TAURI__ = undefined;
  });

  it('closes renderer admission without waiting for Rust-owned IPC', async () => {
    let resolve!: (value: unknown) => void;
    responses.set(
      'native_db_threads',
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = service.getThreads();
    TestBed.inject(AppDataLifetime).end();
    await service.close();
    expect(service.ready()).toBe(false);
    resolve([]);
    await expect(pending).resolves.toEqual([]);
    calls.length = 0;
    await expect(service.getThreads()).rejects.toThrow(
      'account cache binding ended',
    );
    await expect(service.openSession(sessionId)).rejects.toThrow(
      'account cache binding ended',
    );
    expect(service.ready()).toBe(false);
    expect(calls).toEqual([]);
  });

  it('routes pending intents through SQLite with original attachment identities and MIME', async () => {
    const task = {
      clientMessageId: 'cid',
      threadId: 7,
      item: {
        type: 'FILE' as const,
        file: {
          path: 'file.bin',
          name: 'file.bin',
          partId: 'part',
          mimeType: 'application/x-custom',
          size: 4,
        },
      },
    };
    await service.enqueuePendingSend(task);
    expect(calls).toContainEqual({
      cmd: 'native_send_enqueue',
      args: { task },
    });
    responses.set('native_send_get', task);
    expect(await service.pendingSend('cid')).toEqual(task);
    expect(calls).toContainEqual({
      cmd: 'native_send_get',
      args: { clientMessageId: 'cid' },
    });
    responses.set('native_send_list', [task]);
    expect(await service.pendingSends()).toEqual([task]);
    await service.removePendingSend('cid');
    expect(calls).toContainEqual({
      cmd: 'native_send_remove',
      args: { clientMessageId: 'cid' },
    });
    await service.clearPendingSends();
    expect(calls).toContainEqual({ cmd: 'native_send_clear', args: undefined });
    responses.delete('native_send_get');
    expect(await service.pendingSend('missing')).toBeNull();
  });

  it('rejects pending storage work after account closure without invoking SQLite commands', async () => {
    await service.close();
    calls.length = 0;
    await expect(service.pendingSends()).rejects.toThrow();
    await expect(service.pendingSend('cid')).rejects.toThrow();
    await expect(service.removePendingSend('cid')).rejects.toThrow();
    await expect(service.clearPendingSends()).rejects.toThrow();
    await expect(
      service.enqueuePendingSend({
        clientMessageId: 'cid',
        threadId: 7,
        item: { type: 'PURE_TEXT', content: 'hello' },
      }),
    ).rejects.toThrow();
    expect(calls.filter((call) => call.cmd.startsWith('native_send_'))).toEqual(
      [],
    );
  });

  it('rejects browser attachment bytes before invoking native pending storage', async () => {
    const file = {
      partId: 'part',
      path: '/attachments/image.png',
      name: 'image.png',
      mimeType: 'image/png',
      size: 5,
      blob: new Blob(['image']),
    };
    await expect(
      service.enqueuePendingSend({
        clientMessageId: 'file',
        threadId: 7,
        item: { type: 'IMAGE', file },
      }),
    ).rejects.toThrow('not file bytes');
    await expect(
      service.enqueuePendingSend({
        clientMessageId: 'gallery',
        threadId: 7,
        item: { type: 'GALLERY', files: [{ ...file, intent: 'IMAGE' }] },
      }),
    ).rejects.toThrow('not file bytes');
    expect(calls.some((call) => call.cmd === 'native_send_enqueue')).toBe(
      false,
    );
  });

  it('initializes the native account record before opening reads without inventing sync cursors', async () => {
    expect(calls).toContainEqual({
      cmd: 'native_db_initialize_account_state',
      args: {},
    });
    responses.set('native_db_read_account_state', accountState());
    await expect(service.readAccountState()).resolves.toEqual(accountState());
    const initialization = calls.findIndex(
      (call) => call.cmd === 'native_db_initialize_account_state',
    );
    const read = calls.findIndex(
      (call) => call.cmd === 'native_db_read_account_state',
    );
    expect(initialization).toBeLessThan(read);
  });

  it('rejects an account owner different from the activated login', async () => {
    await service.close();
    responses.set('native_db_initialize_account_state', crypto.randomUUID());
    await expect(service.openSession(sessionId)).rejects.toBeInstanceOf(SessionSupersededError);
    expect(service.ready()).toBe(false);
    await expect(service.getThreads()).rejects.toThrow('account cache binding ended');
  });

  it(
    're-arms the account lifetime after logout without a renderer reload',
    async () => {
      TestBed.inject(SessionLifecycleService).invalidateSession();
      await service.close();
      responses.set('native_db_threads', []);
      responses.set('native_db_read_account_state', accountState());
      const next = parseLoginSessionId(crypto.randomUUID());
      responses.set('native_db_initialize_account_state', next);
      await service.openSession(next);
      await expect(service.getThreads()).resolves.toEqual([]);
      await expect(service.readAccountState()).resolves.toEqual(accountState());
      expect(calls).toContainEqual(
        expect.objectContaining({
          cmd: 'native_db_threads',
          args: {},
        }),
      );
      expect(calls).toContainEqual({
        cmd: 'native_db_read_account_state',
        args: {},
      });
      // Rust owns resource scheduling; reopening renderer reads must not start a drain.
      expect(
        calls.some((call) => call.cmd === 'native_db_drain_thread_misc'),
      ).toBe(false);
    },
  );

  it('routes thread reads and writes to typed native commands with the active user id', async () => {
    const thread = {
      threadId: 9,
      publisherNamespaceId: 0,
      selfMentionNamespaceId: null,
      profileRev: 0,
      role: null,
      lastMessageAt: null,
      messageEndSeq: 0,
      groupMetaFeedEndId: null,
      muted: false,
      blocked: false,
      pinned: false,
      pinnedAt: null,
      conversationState: 'ACTIVE',
      lastReadSeq: null,
      unreadCount: 0,
      lastMessageStatus: null,
      lastMessagePreview: null,
      lastMessageSenderAccount: null,
      lastMessageSenderNamespaceId: null,
      type: 'P2P',
      account: 'peer',
      profile: {
        name: '',
        bio: '',
        avatarDigest: null,
      },
    } as ConversationItem;
    responses.set('native_db_threads', [thread]);

    expect(await service.getThreads()).toEqual([thread]);

    expect(calls).toContainEqual(
      expect.objectContaining({
        cmd: 'native_db_threads',
        args: {},
      }),
    );
    expect(service).not.toHaveProperty('patchThread');
    expect(service).not.toHaveProperty('deleteThread');
  });

  it('does not allow a renderer to submit native state-feed pages', async () => {
    expect(service).not.toHaveProperty('applyStateFeedPage');
    expect(calls).not.toContainEqual(
      expect.objectContaining({ cmd: 'native_db_apply_state_feed_page' }),
    );
  });

  it('routes revisioned profile reads without falling back to IndexedDB', async () => {
    const profile: ProfileSnapshot = {
      name: 'Alice',
      account: 'alice',
      avatarDigest: null,
      bio: '',
      publisherNamespaceId: 0,
      profileNamespaceId: 0,
      profileRev: 6,
    };
    responses.set('native_db_get_profile', profile);

    expect(
      await service.getProfile({
        publisherNamespaceId: 0,
        lookup: 'ACCOUNT_PROFILE',
        target: { profileNamespaceId: 0, account: 'alice', rev: 6 },
      }),
    ).toEqual(profile);
    expect(calls).toContainEqual(
      expect.objectContaining({
        cmd: 'native_db_get_profile',
        args: {
          demand: {
            publisherNamespaceId: 0,
            lookup: 'ACCOUNT_PROFILE',
            target: { profileNamespaceId: 0, account: 'alice', rev: 6 },
          },
        },
      }),
    );
  });

  it('reads a digest-selected native file as a Blob', async () => {
    const digest = 'a'.repeat(64);
    responses.set(
      'native_db_get_profile_avatar',
      Array.from(new TextEncoder().encode('cached')),
    );
    const blob = await service.getProfileAvatarBlob(digest);
    expect(blob?.type).toBe('image/webp');
    expect(await blob?.text()).toBe('cached');
    expect(calls).toContainEqual(
      expect.objectContaining({
        cmd: 'native_db_get_profile_avatar',
        args: expect.objectContaining({ digest }),
      }),
    );
  });

  it('routes message cache maintenance, point reads, newest reads and thread cleanup to SQLite', async () => {
    const message = {
      profileNamespaceId: 0,
      publisherNamespaceId: 0,
      originSeq: 3,
      threadId: 9,
      namespaceId: 0,
      seq: 3,
      createdAt: 100,
      updatedAt: 100,
      creator: { account: 'alice', namespaceId: 0 },
      profileRev: 2,
      localState: 'READY',
      isDeleted: false,
      content: 'hello',
      contentType: 'PURE_TEXT',
    } satisfies Message;
    responses.set('native_db_query_messages', [message]);
    responses.set('native_db_get_message', message);
    responses.set('native_db_newest_messages', [message]);

    expect(await service.queryCachedMessages(9, 'desc', 20, 10)).toEqual([
      message,
    ]);
    const stored = { ...message, content: 'stored' };
    responses.set('native_db_put_cached_messages', { messages: [stored] });
    expect(await service.putCachedMessages([])).toEqual({ messages: [] });
    expect(await service.putCachedMessages([message])).toEqual({
      messages: [stored],
    });
    const anchor = { kind: 'local', seq: 3 } as const;
    const outcome = { kind: 'missing', target: anchor } as const;
    const evidence = { threadId: 9, outcome };
    const commit = { messages: [], target: outcome };
    responses.set('native_db_put_cached_messages', commit);
    expect(await service.putCachedMessages([], evidence)).toEqual(commit);
    expect(calls).toContainEqual(
      expect.objectContaining({
        cmd: 'native_db_put_cached_messages',
        args: { sessionId, messages: [], evidence },
      }),
    );
    responses.set('native_db_read_quote_target', outcome);
    expect(await service.readQuoteTarget(9, anchor)).toEqual(outcome);
    responses.set('native_db_read_quote_target', null);
    expect(await service.readQuoteTarget(9, anchor)).toBeUndefined();
    expect(await service.getMessage(9, 3)).toEqual(message);
    expect(await service.getNewestMessages([9])).toEqual([message]);
    await service.deleteMessagesByThread(9);

    expect(calls).toContainEqual(
      expect.objectContaining({
        cmd: 'native_db_query_messages',
        args: {
          sessionId,
          threadId: 9,
          anchor: 10,
          orderBy: 'desc',
          take: 20,
        },
      }),
    );
    expect(calls).toContainEqual(
      expect.objectContaining({
        cmd: 'native_db_put_cached_messages',
        args: {
          sessionId,
          messages: [message],
        },
      }),
    );
    expect(calls).toContainEqual(
      expect.objectContaining({
        cmd: 'native_db_get_message',
        args: { sessionId, threadId: 9, seq: 3 },
      }),
    );
    expect(calls).toContainEqual(
      expect.objectContaining({
        cmd: 'native_db_newest_messages',
        args: { threadIds: [9] },
      }),
    );
    expect(calls).toContainEqual(
      expect.objectContaining({
        cmd: 'native_db_delete_messages_by_thread',
        args: { threadId: 9 },
      }),
    );
  });

  it('releases native renderer state without deleting the cache on logout', async () => {
    await service.close();
    expect(service.ready()).toBe(false);
    expect(calls.some(({ cmd }) => cmd === 'native_db_clear_user')).toBe(false);
  });

  it('counts cached messages in the active native user partition', async () => {
    responses.set('native_db_count_messages', 23);

    expect(await service.countCachedMessages()).toBe(23);
    expect(calls.at(-1)).toEqual({
      cmd: 'native_db_count_messages',
      args: {},
    });
  });
});
