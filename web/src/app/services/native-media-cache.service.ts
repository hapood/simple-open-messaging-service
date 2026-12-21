import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { injectPlatform } from './platform-bridge';
import type { NativeMediaCacheInfo } from './media-cache/media-cache';

/** Settings facade for the authoritative Rust media cache. Browser/PWA deliberately has no instance
 * of this cache and continues to rely on standard private HTTP caching. */
@Injectable({ providedIn: 'root' })
export class NativeMediaCacheService {
  private readonly cache = injectPlatform().mediaCache;
  private readonly destroyRef = inject(DestroyRef);
  private revision = 0;
  private readonly infoState = signal<NativeMediaCacheInfo>({
    limitMb: 512,
    usedBytes: 0,
    avatarBytes: 0,
    temporaryUploadBytes: 0,
  });
  readonly info = this.infoState.asReadonly();
  readonly available = this.cache.supported;

  constructor() {
    if (this.available) {
      // Initialization is best-effort; explicit settings operations still reject to their caller.
      void this.refresh().catch(() => undefined);
    }
  }

  async refresh(): Promise<void> {
    if (!this.available) return;
    await this.update(() => this.cache.getInfo());
  }

  async setLimit(limitMb: number): Promise<void> {
    await this.update(() => this.cache.setLimit(limitMb));
  }

  async clear(): Promise<void> {
    await this.update(() => this.cache.clear());
  }

  private async update(
    operation: () => Promise<NativeMediaCacheInfo>,
  ): Promise<void> {
    if (this.destroyRef.destroyed)
      throw new Error('Media cache owner disposed');
    const revision = ++this.revision;
    const info = await operation();
    // A newer request or owner teardown invalidates publication, not the Rust operation.
    if (!this.destroyRef.destroyed && revision === this.revision) {
      this.infoState.set(info);
    }
  }
}
