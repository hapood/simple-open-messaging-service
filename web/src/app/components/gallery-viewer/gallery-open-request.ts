import type { SourceMessage } from '../message-thread/source-message';
import type { GalleryEntry } from '../message-cards/media-content';

export interface GalleryOpenIntent {
  readonly seqs: readonly number[];
  readonly selectedSeq: number;
  /** Immutable offset within the original message, not the filtered slide list. */
  readonly attachment: number;
}

export interface GalleryOpenRequest extends GalleryOpenIntent {
  readonly threadId: number;
}

export function attachments(message: SourceMessage): readonly GalleryEntry[] {
  if (!message.content) return [];
  switch (message.contentType) {
    case 'GALLERY': return message.content.items;
    case 'IMAGE': return [{ ...message.content, kind: 'IMAGE' }];
    case 'VIDEO': return [{ ...message.content, kind: 'VIDEO' }];
    case 'AUDIO': return [{ ...message.content, kind: 'AUDIO' }];
    case 'FILE': return [{ ...message.content, kind: 'FILE' }];
    default: return [];
  }
}
