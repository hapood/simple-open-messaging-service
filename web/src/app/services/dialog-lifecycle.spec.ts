import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { DialogRef } from './dialog-lifecycle';

describe('dialog-owned back protocol', () => {
  it('dispatches to the exact instance and allows explicit ignore', () => {
    const close = vi.fn();
    const ref = new DialogRef(close, new AbortController().signal);
    const ignore = vi.fn();
    const unregister = ref.register({ requestBack: ignore });
    ref.requestBack();
    expect(ignore).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    unregister();
    ref.requestBack();
    expect(ignore).toHaveBeenCalledOnce();
  });

  it('separates parent work cancellation from release and replays release once', () => {
    const parent = new AbortController();
    const close = vi.fn();
    const ref = new DialogRef(close, parent.signal);
    parent.abort();
    expect(ref.signal.aborted).toBe(true);
    expect(ref.closed).toBe(false);
    ref.release('stack-cleared');
    ref.release('close');
    const released = vi.fn();
    ref.closed$.subscribe(released);
    expect(released).toHaveBeenCalledExactlyOnceWith('stack-cleared');
    ref.close();
    expect(close).not.toHaveBeenCalled();
  });
});
