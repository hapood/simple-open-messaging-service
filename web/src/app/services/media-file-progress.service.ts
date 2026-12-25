import { injectPlatform } from './platform-bridge';
import { Injectable } from '@angular/core';
import { Observable, shareReplay } from 'rxjs';
import type { SseFrame } from '../../../../shared/sse-client';
import { consumeAppSse } from './sse-client';
import { mediaSource } from '../components/message-cards/media-source';
import { apiPrefix } from './constants';
/** Progress is scoped by the authorized resource URL, not a renderer item. */
export interface MediaProgressRequest {
  url: string;
}

import type { MediaFileProgress } from '../../../../shared/media-file-progress';
export type { MediaFileProgress };

/**
 * Each mounted painter subscribes to the resource's progress, while identical
 * concurrent observations share a single SSE stream until all unsubscribe or
 * the stream terminates.
 */
@Injectable({ providedIn: 'root' })
export class MediaFileProgressService {
  private readonly platform = injectPlatform();
  private readonly activeStreams = new Map<
    string,
    Observable<MediaFileProgress>
  >();

  observe(media: MediaProgressRequest): Observable<MediaFileProgress> {
    let source: ReturnType<typeof mediaSource>;
    try {
      source = mediaSource(media.url);
    } catch (error) {
      return new Observable((subscriber) => subscriber.error(error));
    }
    if (source.kind === 'unmanaged') {
      return new Observable((subscriber) => {
        // Local previews have no server acquisition task to observe.
        subscriber.next({
          status: 'ready',
          preview: 'original',
          loaded: 0,
          total: null,
          bytesPerSecond: null,
        });
        subscriber.complete();
      });
    }
    const path = `${apiPrefix()}/message/media-file-progress?threadId=${source.threadId}&seq=${source.seq}&digest=${source.digest}`;
    const existing = this.activeStreams.get(path);
    if (existing) return existing;

    const shared = new Observable<MediaFileProgress>((subscriber) => {
      const onFrame = (frame: SseFrame) => {
        if (
          subscriber.closed ||
          frame.event !== 'MEDIA_FILE_DOWNLOAD_PROGRESS' ||
          !frame.data
        )
          return;
        const value: unknown = JSON.parse(frame.data);
        if (!isProgress(value)) throw new Error('Invalid media progress');
        subscriber.next(value);
        if (value.status === 'ready' || value.status === 'failed')
          subscriber.complete();
      };
      const ended = () => {
        if (!subscriber.closed)
          subscriber.error(new Error('Media progress ended before completion'));
      };
      const aborter = new AbortController();
      void consumeAppSse(this.platform.httpStream, path, {
        signal: aborter.signal,
        onFrame,
      }).then(ended, (error) => {
        if (!aborter.signal.aborted) subscriber.error(error);
      });
      return () => {
        this.activeStreams.delete(path);
        aborter.abort();
      };
    }).pipe(shareReplay({ bufferSize: 1, refCount: true }));

    this.activeStreams.set(path, shared);
    return shared;
  }
}

function isProgress(value: unknown): value is MediaFileProgress {
  if (!value || typeof value !== 'object') return false;
  const progress = value as Record<string, unknown>;
  if (!isNonNegativeNumber(progress['loaded'])) return false;
  if (progress['total'] !== null && !isNonNegativeNumber(progress['total']))
    return false;

  if (progress['status'] !== 'ready' && 'preview' in progress) return false;
  switch (progress['status']) {
    case 'downloading':
      return isNonNegativeNumber(progress['bytesPerSecond']);
    case 'ready':
      return (
        progress['bytesPerSecond'] === null &&
        (progress['preview'] === 'original' ||
          progress['preview'] === 'thumbnail' ||
          progress['preview'] === null)
      );
    case 'pending':
    case 'failed':
      return progress['bytesPerSecond'] === null;
    default:
      return false;
  }
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
