import { tauriInvoke } from '../platform/internal/native-ipc';
import { UnsupportedCapabilityError } from '../platform/unsupported-capability-error';
import type { NativeMediaCacheInfo, PlatformMediaCache } from './media-cache';

export const browserMediaCache: PlatformMediaCache = {
  supported: false,
  async getInfo() {
    throw new UnsupportedCapabilityError('mediaCache.getInfo');
  },
  async setLimit(_limitMb) {
    throw new UnsupportedCapabilityError('mediaCache.setLimit');
  },
  async clear() {
    throw new UnsupportedCapabilityError('mediaCache.clear');
  },
  async hasCached(_path) {
    throw new UnsupportedCapabilityError('mediaCache.hasCached');
  },
};

/** Capture the optional shell operation before Rust starts; never resolve a new host after await. */
export function createNativeMediaCache(
  captureShellClear?: () => () => void,
): PlatformMediaCache {
  return {
    supported: true,
    getInfo: () => tauriInvoke<NativeMediaCacheInfo>('get_media_cache_info'),
    setLimit: (limitMb) =>
      tauriInvoke<NativeMediaCacheInfo>('set_media_cache_limit', { limitMb }),
    async clear() {
      const clearShell = captureShellClear?.();
      const info = await tauriInvoke<NativeMediaCacheInfo>('clear_media_cache');
      // WebView has a secondary decoded/HTTP cache. Durable avatars remain owned by Rust.
      clearShell?.();
      return info;
    },
    hasCached: (path) => tauriInvoke<boolean>('has_cached_media', { path }),
  };
}
