import type { GalleryEntry } from '../message-cards/media-content';
import type { SourceMessage } from '../message-thread/source-message';
import { attachments } from './gallery-open-request';

export const MEDIA_STATUS = {
  READY: 'ready',
  PENDING: 'pending',
  DOWNLOADING: 'downloading',
  FAILED: 'failed',
} as const;

export interface GallerySlide {
  readonly resource: GalleryEntry;
  readonly seq: number;
  readonly attachment: number;
  readonly creator: SourceMessage['creator'];
  readonly createdAt: number;
}

export function gallerySlides(message: SourceMessage): GallerySlide[] {
  return attachments(message).map((resource, attachment) => ({
    resource,
    attachment,
    seq: message.seq,
    creator: message.creator,
    createdAt: message.createdAt,
  }));
}
