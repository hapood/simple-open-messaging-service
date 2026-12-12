import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { DialogRef, DialogRegistry } from './dialog-lifecycle';

describe('dialog-owned back protocol', () => {
  it('dispatches to the exact instance and allows explicit ignore', () => {
    const close = vi.fn();
    const ref = new DialogRef(1, close);
    const ignore = vi.fn();
    const unregister = ref.register({ requestBack: ignore });
    ref.requestBack();
    expect(ignore).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    unregister();
    ref.requestBack();
    expect(ignore).toHaveBeenCalledOnce();
  });

  it('keeps local and global owners separate, including a stale close', () => {
    const registry = new DialogRegistry();
    const localEntries = new Set([-1]);
    const globalEntries = new Set([1, 2]);
    const local = registry.bind(-1, () => localEntries.delete(-1));
    const global = registry.bind(1, () => globalEntries.delete(1));
    local.register({ requestBack: () => local.close() });
    global.register({ requestBack: () => global.close() });
    registry.requestBack(1);
    expect(localEntries.has(-1)).toBe(true);
    expect(globalEntries.has(1)).toBe(false);
    global.close();
    expect(globalEntries.has(2)).toBe(true);
    registry.requestBack(-1);
    expect(localEntries.size).toBe(0);
  });

  it('supports internal confirmation without automatic close', () => {
    const close = vi.fn();
    const confirm = vi.fn();
    const ref = new DialogRef(1, close);
    ref.register({ requestBack: confirm });
    ref.requestBack();
    expect(confirm).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    ref.close('confirmed');
    expect(close).toHaveBeenCalledWith('confirmed');
  });
});
