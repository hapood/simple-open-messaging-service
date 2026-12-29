import { afterEach, expect, it, vi } from 'vitest';
import { nativeForeground$ } from './foreground.adapter';
import { nativeTauriFixture } from './internal/native-ipc.test-helper';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('uses host focus without DOM focus and rejects stale samples after blur', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  let notify!: (focused: boolean) => void;
  let resolve!: (value: boolean) => void;
  const remove = vi.fn();
  const invoke = vi.fn(async () => true).mockImplementationOnce(() => new Promise<boolean>(r => { resolve = r; }));
  vi.stubGlobal('__TAURI__', nativeTauriFixture({
    core: { invoke },
    event: { listen: async (_name, handler) => {
      notify = focused => handler({ payload: focused } as Parameters<typeof handler>[0]);
      return remove;
    } },
  }));
  const seen: boolean[] = [];
  const sub = nativeForeground$.subscribe(value => seen.push(value));
  try {
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    notify(false);
    resolve(true);
    await Promise.resolve();
    expect(seen).toEqual([false]);
    notify(true);
    await vi.waitFor(() => expect(seen).toEqual([false, true]));
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(seen).toEqual([false, true, false]);
  } finally {
    sub.unsubscribe();
  }
  expect(remove).toHaveBeenCalledOnce();
});
