import { tauriInvoke, listenEvent } from '../platform/internal/native-ipc';
import { UnsupportedCapabilityError } from '../platform/unsupported-capability-error';
import type { MediaEntryChange, NativeMediaCacheInfo, PlatformMediaCache } from './media-cache';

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
  subscribe(_listener) {
    // A nonexistent cache emits no entry changes; an error stream would force callers to branch.
    return () => undefined;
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
    subscribe(listener) {
      // The subscription itself is eager: Rust starts emitting immediately, so late listeners
      // only miss events that happened before their subscription, never ones after it.
      const stop = listenEvent<{ key?: string; kind: string }>(
        'media-entries-changed',
        ({ payload }) => {
          if (payload.kind === 'cleared') {
            listener({ kind: 'cleared' });
          } else if (
            (payload.kind === 'downloaded' || payload.kind === 'evicted') &&
            typeof payload.key === 'string'
          ) {
            listener({ kind: payload.kind, key: payload.key });
          }
        },
      );
      return () => {
        void stop.then((unlisten) => unlisten()).catch(() => undefined);
      };
    },
  };
}
