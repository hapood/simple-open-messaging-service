import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserClientStorage } from '../browser-client-storage';
import { createSessionCacheDescriptor } from './session-identity';

const owned: BrowserClientStorage[] = [];

function storage(worker?: Worker): BrowserClientStorage {
  const result = new BrowserClientStorage(() => worker ?? null);
  owned.push(result);
  return result;
}

async function writeProbe(cache: BrowserClientStorage, name: string): Promise<void> {
  await (
    await cache.db()
  ).put('profiles', {
    publisherNamespaceId: 1,
    profileNamespaceId: 1,
    account: 'probe',
    profileRev: 1,
    name,
    avatarDigest: null,
    bio: '',
  });
}

async function readProbe(cache: BrowserClientStorage): Promise<string | undefined> {
  return (await (await cache.db()).get('profiles', [1, 1, 'probe', 1]))?.name;
}

afterEach(async () => {
  for (const item of owned.splice(0)) await item.closeAndDelete('1');
});

describe('session-bound browser cache', () => {
  it('uses one fixed account database and deletes it at logout', async () => {
    const cache = storage();
    const descriptor = createSessionCacheDescriptor();
    cache.bindSessionCache(descriptor);
    expect((await cache.openForUser('1'))?.name).toBe(descriptor.indexedDbName);
    const names = (await indexedDB.databases()).map((item) => item.name);
    expect(names).toContain(descriptor.indexedDbName);
    await cache.closeAndDelete('1');
    const remaining = (await indexedDB.databases()).map((item) => item.name);
    expect(remaining).not.toContain(descriptor.indexedDbName);
  });

  it('initializes the cache tables before HELLO without publishing a user handle', async () => {
    const cache = storage();
    const descriptor = createSessionCacheDescriptor();
    cache.bindSessionCache(descriptor);
    await cache.initializeSessionCache();
    expect(cache.ready()).toBe(false);
    expect((await cache.openExistingForUser('1'))?.name).toBe(
      descriptor.indexedDbName,
    );
    expect(cache.ready()).toBe(true);
  });

  it('retains the same cache on restoration and gives the next login the same fixed name', async () => {
    const descriptor = createSessionCacheDescriptor();
    const original = storage();
    original.bindSessionCache(descriptor);
    await original.openForUser('1');
    await writeProbe(original, 'old-session');
    await original.close();

    const restored = storage();
    restored.bindSessionCache(descriptor);
    await restored.openExistingForUser('1');
    expect(await readProbe(restored)).toBe('old-session');
    // One cache name serves every login, so the ended login's data must be deleted
    // before the next login reuses the name.
    await restored.closeAndDelete('1');

    const successor = storage();
    const next = createSessionCacheDescriptor();
    expect(next.id).not.toBe(descriptor.id);
    expect(next.indexedDbName).toBe(descriptor.indexedDbName);
    successor.bindSessionCache(next);
    await successor.openForUser('1');
    expect(await readProbe(successor)).toBeUndefined();
  });

  it('rejects rebinding live or closing resources, then permits rebinding after deletion', async () => {
    const cache = storage();
    const first = createSessionCacheDescriptor();
    const second = createSessionCacheDescriptor();
    cache.bindSessionCache(first);
    await cache.openForUser('1');
    expect(() => cache.bindSessionCache(second)).toThrow(
      'close session resources',
    );
    const deleting = cache.closeAndDelete('1');
    expect(() => cache.bindSessionCache(second)).toThrow(
      'close session resources',
    );
    await deleting;
    cache.bindSessionCache(second);
    expect((await cache.openForUser('1'))?.name).toBe(second.indexedDbName);
  });

  it('rejects a different user instead of deleting and reusing the login cache', async () => {
    const cache = storage();
    const descriptor = createSessionCacheDescriptor();
    cache.bindSessionCache(descriptor);
    await cache.openForUser('1');
    await writeProbe(cache, 'original-user');
    await expect(cache.openForUser('2')).rejects.toThrow(
      'bound to another user',
    );
    expect(await readProbe(cache)).toBe('original-user');
  });

  it('rebuilds the bound session cache without falling back to user-named databases', async () => {
    const cache = storage();
    const descriptor = createSessionCacheDescriptor();
    cache.bindSessionCache(descriptor);
    await cache.openForUser('1');
    await writeProbe(cache, 'before-rebuild');
    expect((await cache.recreateForUser('1'))?.name).toBe(
      descriptor.indexedDbName,
    );
    expect(await readProbe(cache)).toBeUndefined();
    expect((await indexedDB.databases()).map((item) => item.name)).toContain(
      descriptor.indexedDbName,
    );
  });

  it('passes the immutable descriptor when assigning database worker ownership', async () => {
    const worker = {
      onmessage: null,
      onerror: null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    } as unknown as Worker;
    const cache = storage(worker);
    const descriptor = createSessionCacheDescriptor();
    cache.bindSessionCache(descriptor);
    await cache.openForUser('1');
    const binding = cache.createThreadFeedPort();
    const request = vi.mocked(worker.postMessage).mock.calls[0][0] as {
      id: number;
      port: MessagePort;
      cacheDescriptor: unknown;
    };
    expect(request.cacheDescriptor).toEqual(descriptor);
    worker.onmessage!.call(worker, {
      data: { id: request.id, ok: true },
    } as MessageEvent);
    const port = await binding;
    port?.close();
    request.port.close();
  });
});
