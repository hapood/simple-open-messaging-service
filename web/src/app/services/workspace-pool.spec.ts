import { signal } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import type { ChatboxHostRef } from '../components/message-thread/chatbox-host.contract';
import { ChatboxActivationService } from './chatbox-activation.service';
import { WorkspacePool } from './workspace-pool';

function host(activation: ChatboxActivationService, threadId: number): ChatboxHostRef {
  const registration = activation.register(signal({ kind: 'chat', threadId } as const));
  return {
    ...registration, kind: 'chat', handleBack: () => false,
    show: signal(false), idle: signal(true), setPresentation: vi.fn(), prepareFrame: vi.fn(),
    lifetime: new AbortController().signal, destroy: vi.fn(registration.release),
  };
}

describe('workspace host pool', () => {
  it('keeps ownership independent of activation and releases each host once', () => {
    const activation = new ChatboxActivationService();
    const pool = new WorkspacePool(2);
    const a = host(activation, 1);
    const b = host(activation, 2);
    pool.add(a);
    pool.add(b);
    b.activate();
    expect(pool.find(h => h.info === activation.active())).toBe(b);
    expect(pool.full).toBe(true);
    expect(() => pool.add(host(activation, 3))).toThrow();
    pool.destroy(a);
    pool.destroy(a);
    expect(a.destroy).toHaveBeenCalledOnce();
    expect(activation.activeThreadId()).toBe(2);
    pool.destroyAll();
    expect(activation.active()).toBeNull();
    expect(pool.find(() => true)).toBeUndefined();
  });

  it('transfers only hidden hosts to pending opens without destroying them', () => {
    const activation = new ChatboxActivationService();
    const pool = new WorkspacePool(1);
    const shown = signal(true);
    const candidate = { ...host(activation, 1), show: shown };
    pool.add(candidate);
    expect(() => pool.take(candidate)).toThrow();
    shown.set(false);
    pool.take(candidate);
    expect(pool.full).toBe(false);
    expect(candidate.destroy).not.toHaveBeenCalled();
    pool.add(candidate);
    expect(pool.full).toBe(true);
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
    expect(pool.find(() => true)).toBeUndefined();
  });

  it.each([0, -1, 1.5])('rejects invalid capacity %s', capacity => {
    expect(() => new WorkspacePool(capacity)).toThrow('positive integer');
  });
});
