export interface NativeMediaCacheInfo {
  limitMb: number;
  usedBytes: number;
  avatarBytes: number;
  temporaryUploadBytes: number;
}

export const MEDIA_CACHE_LIMIT_OPTIONS_MB = [
  128, 256, 512, 1024, 2048,
] as const;

/** Push notification for a durable cache entry change. Keys are content digests. */
export type MediaEntryChange =
  | { kind: 'downloaded'; key: string }
  | { kind: 'evicted'; key: string }
  | { kind: 'cleared' };

/** Extract the content digest Rust uses as the cache key for a media path. Message asset paths
 *  are content-addressed by protocol (the server-issued SHA-256 digest is the file name), so this
 *  is a protocol rule, not a mirror of Rust internals. Null is defensive only: a caller that fed
 *  in a non-addressed path (thumbnails, avatars) can never match a media_entries event. */
export function mediaEntryKey(path: string): string | null {
  const name = (path.split('?')[0] ?? '').split('/').pop() ?? '';
  const digest = name.split('.')[0] ?? '';
  return /^[0-9a-f]{64}$/.test(digest) ? digest : null;
}

/** Rust owns cache contents and policy. Unsupported hosts reject every command/query. */
export interface PlatformMediaCache {
  readonly supported: boolean;
  getInfo(): Promise<NativeMediaCacheInfo>;
  setLimit(limitMb: number): Promise<NativeMediaCacheInfo>;
  clear(): Promise<NativeMediaCacheInfo>;
  hasCached(path: string): Promise<boolean>;
  /** Subscribe to durable entry changes. On unsupported hosts the stream simply never emits. */
  subscribe(listener: (change: MediaEntryChange) => void): () => void;
}
