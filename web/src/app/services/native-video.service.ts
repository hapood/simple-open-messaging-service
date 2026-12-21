import { Injectable } from '@angular/core';
import { injectPlatform, type LocalVideoStream } from './platform-bridge';
import { videoCasDigest } from './video/video-cas';

/** Kept as a rollback switch while Android uses the WebView player over Rust loopback. */
export const ANDROID_MEDIA3_ENABLED = false;

/** Video playback shares the authenticated native cache; posters come from the server. */
@Injectable({ providedIn: 'root' })
export class NativeVideoService {
  private readonly platform = injectPlatform();
  async open(path: string): Promise<boolean> {
    const digest = videoCasDigest(path);
    if (!ANDROID_MEDIA3_ENABLED || !digest) return false;
    try {
      const stream = await this.platform.createLocalVideoStream(path);
      if (!stream) return false;
      this.platform.video.open(stream.streamUrl, digest);
      return true;
    } catch {
      return false;
    }
  }

  async stream(path: string): Promise<LocalVideoStream | null> {
    try {
      return await this.platform.createLocalVideoStream(path);
    } catch {
      return null;
    }
  }

  thumbnailUrl(path: string): string {
    return this.platform.mediaUrl.chatThumbnailUrl(path);
  }
}
