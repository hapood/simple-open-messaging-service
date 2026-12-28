import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM } from './platform-bridge';
import { NativeMediaCacheService } from './native-media-cache.service';
import { browserMediaCache } from './media-cache/media-cache-runtime';
import type {
  NativeMediaCacheInfo,
  PlatformMediaCache,
} from './media-cache/media-cache';

const info: NativeMediaCacheInfo = {
  limitMb: 512,
  usedBytes: 0,
  avatarBytes: 0,
  temporaryUploadBytes: 0,
};
function deferred() {
  let resolve!: (value: NativeMediaCacheInfo) => void;
  const promise = new Promise<NativeMediaCacheInfo>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function setup(cache: PlatformMediaCache) {
  TestBed.configureTestingModule({
    providers: [{ provide: PLATFORM, useValue: { mediaCache: cache } }],
  });
  return TestBed.inject(NativeMediaCacheService);
}

describe('media cache facade lifetime', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('does not initialize an unsupported cache and rejects mutations', async () => {
    const getInfo = vi.fn(browserMediaCache.getInfo);
    const service = setup({ ...browserMediaCache, getInfo });
    expect(service.available).toBe(false);
    expect(getInfo).not.toHaveBeenCalled();
    await expect(service.clear()).rejects.toThrow('mediaCache.clear');
    await expect(service.setLimit(128)).rejects.toThrow('mediaCache.setLimit');
  });

  it('does not publish an older refresh over a newer mutation', async () => {
    const initial = deferred();
    const cache: PlatformMediaCache = {
      supported: true,
      getInfo: () => initial.promise,
      setLimit: async (limitMb) => ({ ...info, limitMb }),
      clear: async () => info,
      hasCached: async () => false,
      subscribe: () => () => undefined,
    };
    const service = setup(cache);
    await service.setLimit(128);
    initial.resolve(info);
    await initial.promise;
    expect(service.info().limitMb).toBe(128);
  });

  it('lets an admitted operation finish without publishing after destruction', async () => {
    const pending = deferred();
    const service = setup({
      supported: true,
      getInfo: async () => info,
      setLimit: async () => info,
      clear: () => pending.promise,
      hasCached: async () => false,
      subscribe: () => () => undefined,
    });
    await Promise.resolve();
    const clearing = service.clear();
    TestBed.resetTestingModule();
    pending.resolve({ ...info, limitMb: 128 });
    await clearing;
    expect(service.info().limitMb).toBe(512);
    await expect(service.clear()).rejects.toThrow('disposed');
  });
});
