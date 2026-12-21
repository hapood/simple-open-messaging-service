import { afterEach, describe, expect, it, vi } from 'vitest';
import { nativeTauriFixture } from '../platform/internal/native-ipc.test-helper';
import {
  browserMediaCache,
  createNativeMediaCache,
} from './media-cache-runtime';
import { UnsupportedCapabilityError } from '../platform/unsupported-capability-error';

const info = {
  limitMb: 512,
  usedBytes: 0,
  avatarBytes: 0,
  temporaryUploadBytes: 0,
};

describe('media cache platform adapters', () => {
  const original = window.__TAURI__;
  afterEach(() => {
    window.__TAURI__ = original;
  });

  it('rejects every browser operation explicitly', async () => {
    expect(browserMediaCache.supported).toBe(false);
    for (const operation of [
      () => browserMediaCache.getInfo(),
      () => browserMediaCache.setLimit(128),
      () => browserMediaCache.clear(),
      () => browserMediaCache.hasCached('/image'),
    ])
      await expect(operation()).rejects.toBeInstanceOf(
        UnsupportedCapabilityError,
      );
  });

  it('forwards typed native queries and settings', async () => {
    const invoke = vi.fn().mockResolvedValue(info);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    const cache = createNativeMediaCache();
    expect(await cache.getInfo()).toEqual(info);
    await cache.setLimit(128);
    invoke.mockResolvedValueOnce(true);
    expect(await cache.hasCached('/image')).toBe(true);
    expect(invoke.mock.calls).toEqual([
      ['get_media_cache_info', undefined],
      ['set_media_cache_limit', { limitMb: 128 }],
      ['has_cached_media', { path: '/image' }],
    ]);
  });

  it('captures shell cleanup before awaiting Rust', async () => {
    let complete!: (value: typeof info) => void;
    window.__TAURI__ = nativeTauriFixture({
      core: {
        invoke: () =>
          new Promise<typeof info>((resolve) => {
            complete = resolve;
          }),
      },
    });
    const first = vi.fn();
    const successor = vi.fn();
    let clear = first;
    const cache = createNativeMediaCache(() => clear);
    const pending = cache.clear();
    clear = successor;
    complete(info);
    await expect(pending).resolves.toEqual(info);
    expect(first).toHaveBeenCalledOnce();
    expect(successor).not.toHaveBeenCalled();
  });

  it('propagates failures without reporting successful cleanup', async () => {
    const error = new Error('Rust failed');
    window.__TAURI__ = nativeTauriFixture({ core: { invoke: vi.fn().mockRejectedValue(error) } });
    const clear = vi.fn();
    await expect(createNativeMediaCache(() => clear).clear()).rejects.toBe(
      error,
    );
    expect(clear).not.toHaveBeenCalled();
  });
});
