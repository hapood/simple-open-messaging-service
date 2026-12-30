import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { playgroundConfig } from '../../../playground/playground.config';
import { showcaseProviders } from '../../../playground/showcase-providers';
import { DownloadService } from '../../services/download.service';
import { ForwardDetailComponent } from './forward-detail.component';
import { forwardAssetPaths, forwardMedia } from './forward-media';

const digest = 'ab'.repeat(32);
const url = `/uploads/msg-assets/ab/ab/${digest}`;
const authorized = `${url}?threadId=42&seq=7`;
const accessContext = { threadId: 42, seq: 7 };
const assets = [{ digest, bytes: 123 }];
const paths = forwardAssetPaths({ accessContext, assets });
const resource = { url, name: 'clip', size: 123, mimeType: 'video/mp4', duration: 10, w: 240, h: 120 };

describe('forward media', () => {
  it.each(['IMAGE', 'VIDEO', 'AUDIO', 'FILE'])('uses the carrier for %s', contentType => {
    expect(forwardMedia({ contentType, content: JSON.stringify(resource) }, paths))
      .toMatchObject([{ kind: contentType, url: authorized }]);
  });

  it.each([authorized, 'https://example.org/file', url.replace('ab/ab', 'ff/ff'), url.replace(digest, 'ab'.repeat(31) + 'ff')])(
    'rejects an unbound gallery member rather than changing snapshot indices: %s', invalid => {
      const items = [{ ...resource, kind: 'VIDEO' }, { ...resource, kind: 'IMAGE', url: invalid }];
      expect(forwardMedia({ contentType: 'GALLERY', content: JSON.stringify({ items }) }, paths)).toEqual([]);
    },
  );

  it('never submits a resource without valid carrier coordinates', () => {
    expect(forwardAssetPaths({ assets, accessContext: { threadId: 42, seq: 0 } }).size).toBe(0);
  });

  it('keeps the root carrier inside nested snapshots and pauses only on hide, idle or leaving the bundle', () => {
    const download = vi.fn().mockResolvedValue(undefined);
    TestBed.configureTestingModule({ providers: [
      ...playgroundConfig.providers, ...showcaseProviders,
      { provide: DownloadService, useValue: { download } },
    ] });
    const fixture = TestBed.createComponent(ForwardDetailComponent);
    const host = fixture.componentInstance;
    const row = { id: 1, profile: { displayName: 'A' }, sentAt: 1 };
    const items = [{ ...resource, kind: 'VIDEO' }, { ...resource, kind: 'AUDIO' }];
    fixture.componentRef.setInput('page', {
      kind: 'forward', rootBundleId: 'root', bundleId: 'root', accessContext: { threadId: 91, seq: 9 },
      closure: { id: 'root', accessContext, assets,
        messages: [{ ...row, contentType: 'FORWARD', content: '', childBundleId: 'nested' }],
        children: [{ id: 'nested', messages: [{ ...row, contentType: 'GALLERY', content: JSON.stringify({ items }) }] }],
      },
    });
    host.setPresentation(true, false);
    host.activate();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    element.querySelector<HTMLButtonElement>('article button')!.click();
    fixture.detectChanges();
    const video = element.querySelector('video')!;
    const audio = element.querySelector('audio')!;
    expect(video.src).toContain(authorized);
    const pauseVideo = vi.spyOn(video, 'pause');
    const pauseAudio = vi.spyOn(audio, 'pause');
    element.querySelector<HTMLButtonElement>('app-forward-media button')!.click();
    expect(download).toHaveBeenCalledWith({ threadId: 42, path: authorized, filename: 'clip', mimeType: 'video/mp4' });
    host.deactivate();
    expect(pauseVideo).not.toHaveBeenCalled();
    host.setPresentation(false, false);
    expect(pauseVideo).toHaveBeenCalledOnce();
    host.setPresentation(true, true);
    expect(pauseAudio).toHaveBeenCalledTimes(2);
    host.setPresentation(true, false);
    host.activate();
    expect(host.handleBack()).toBe(true);
    expect(pauseVideo).toHaveBeenCalledTimes(3);
    fixture.destroy();
  });
});
