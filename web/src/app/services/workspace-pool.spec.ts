import { signal } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import type { ChatboxHostRef } from '../components/message-thread/chatbox-host.contract';
import { ChatboxActivationService } from './chatbox-activation.service';
import { WorkspacePool } from './workspace-pool';
import { workspacePageKey } from './workspace-page';

function host(activation: ChatboxActivationService, threadId: number): ChatboxHostRef {
  const registration = activation.register(signal({ kind: 'chat', threadId } as const));
  return {
    ...registration, kind: 'chat', handleBack: () => false,
    finishAnimation: vi.fn(), unbind: vi.fn(), destroy: vi.fn(registration.release),
  };
}

describe('workspace host pool', () => {
  it('tracks recency separately from activation and releases only the actual owner', () => {
    const activation = new ChatboxActivationService();
    const pool = new WorkspacePool(2);
    const a = host(activation, 1);
    const b = host(activation, 2);
    pool.add(a);
    pool.add(b);
    b.activate();
    pool.touch(a);
    expect(pool.oldest).toBe(b);
    expect(pool.find(h => h.info === activation.active())).toBe(b);
    expect(pool.full).toBe(true);
    expect(() => pool.add(host(activation, 3))).toThrow();
    pool.destroy(a);
    pool.destroy(a);
    expect(a.destroy).toHaveBeenCalledOnce();
    expect(activation.activeThreadId()).toBe(2);
    pool.destroyAll();
    expect(activation.active()).toBeNull();
    expect(pool.oldest).toBeUndefined();
  });

  it('releases remaining hosts even if an earlier cleanup throws', () => {
    const activation = new ChatboxActivationService();
    const pool = new WorkspacePool();
    const a = host(activation, 1);
    const b = host(activation, 2);
    pool.add(a);
    pool.add(b);
    vi.mocked(a.destroy).mockImplementation(() => { throw new Error('cleanup'); });
    expect(() => pool.destroyAll()).toThrow(AggregateError);
    expect(b.destroy).toHaveBeenCalledOnce();
    expect(pool.oldest).toBeUndefined();
  });

  it('keys forwarded records by bundle only', () => {
    const key = (seq: number) => workspacePageKey({
      kind: 'forward', bundleId: 'bundle', rootBundleId: 'root', accessContext: { threadId: 1, seq },
    });
    expect(key(1)).toBe(key(2));
  });
});
