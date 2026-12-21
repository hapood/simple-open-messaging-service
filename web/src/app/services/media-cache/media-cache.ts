export interface NativeMediaCacheInfo {
  limitMb: number;
  usedBytes: number;
  avatarBytes: number;
  temporaryUploadBytes: number;
}

export const MEDIA_CACHE_LIMIT_OPTIONS_MB = [
  128, 256, 512, 1024, 2048,
] as const;

/** Rust owns cache contents and policy. Unsupported hosts reject every command/query. */
export interface PlatformMediaCache {
  readonly supported: boolean;
  getInfo(): Promise<NativeMediaCacheInfo>;
  setLimit(limitMb: number): Promise<NativeMediaCacheInfo>;
  clear(): Promise<NativeMediaCacheInfo>;
  hasCached(path: string): Promise<boolean>;
}
