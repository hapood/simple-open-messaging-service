import { bootstrapPlatform } from './platform/platform.factory';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { PLATFORM, type PlatformBridge } from './platform-bridge';
import { createMediaUrl } from './media-url';
import { NativeVideoService } from './native-video.service';
import { NativeImageDownloadAdapter } from './image-download.adapter';
import { AvatarPresentationService } from '../components/user-avatar/avatar-presentation.service';

function provideMediaUrl() {
  const mediaUrl = {
    assetUrl: vi.fn((path: string | null | undefined) => `injected:${path}`),
    chatThumbnailUrl: vi.fn(
      (path: string | null | undefined) => `thumbnail:${path}`,
    ),
  };
  const platform: PlatformBridge = new Proxy(bootstrapPlatform(), {
    get(target, key) {
      return key === 'mediaUrl' ? mediaUrl : Reflect.get(target, key);
    },
  });
  TestBed.configureTestingModule({
    providers: [{ provide: PLATFORM, useValue: platform }],
  });
  return mediaUrl;
}

describe('media URL capability', () => {
  const tauri = window.__TAURI__;
  afterEach(() => {
    TestBed.resetTestingModule();
    window.__TAURI__ = tauri;
  });

  it.each(['', 'http://media.localhost', 'media://localhost'] as const)(
    'preserves URL semantics with prefix %s',
    (prefix) => {
      const media = createMediaUrl(prefix);
      for (const value of [null, undefined, '']) {
        expect(media.assetUrl(value)).toBe('');
        expect(media.chatThumbnailUrl(value)).toBe('');
      }
      for (const value of [
        'blob:optimistic',
        'data:image/png;base64,AA',
        'https://cdn/image',
        'http://cdn/image',
        'relative.png',
      ]) {
        expect(media.assetUrl(value)).toBe(value);
        expect(media.chatThumbnailUrl(value)).toBe(value);
      }
      expect(media.assetUrl('/uploads/photo')).toBe(`${prefix}/uploads/photo`);
      expect(
        media.chatThumbnailUrl('/uploads/msg-assets/a?threadId=2&seq=3'),
      ).toBe(`${prefix}/uploads/thumbnails/a?threadId=2&seq=3`);
    },
  );

  it('uses the injected capability for posters and immediate/resolved avatars', async () => {
    const mediaUrl = provideMediaUrl();
    expect(TestBed.inject(NativeVideoService).thumbnailUrl('/video')).toBe(
      'thumbnail:/video',
    );
    const service = TestBed.inject(AvatarPresentationService);
    const source = {
      kind: 'snapshot',
      name: 'Test',
      imageUrl: '/avatar',
    } as const;
    expect(service.initialView(source).imageUrl).toBe('injected:/avatar');
    expect((await firstValueFrom(service.resolve(source))).imageUrl).toBe(
      'injected:/avatar',
    );
    expect(mediaUrl.assetUrl).toHaveBeenCalledWith('/avatar');
  });

  it('captures the injected media mapping before asynchronous native transfer completes', async () => {
    const mediaUrl = provideMediaUrl();
    const release = vi.fn();
    window.__TAURI__ = nativeTauriFixture({
      core: { invoke: vi.fn(async () => ({ path: '/image', size: 10 })) },
      event: { listen: vi.fn(async () => release) },
    });
    const event = await firstValueFrom(
      TestBed.inject(NativeImageDownloadAdapter).download('/image'),
    );
    expect(event.type).toBe('completed');
    if (event.type === 'completed')
      expect(event.artifact.displayUrl).toBe('injected:/image');
    expect(mediaUrl.assetUrl).toHaveBeenCalledExactlyOnceWith('/image');
    expect(release).toHaveBeenCalledOnce();
  });
});
