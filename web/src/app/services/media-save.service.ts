import { Injectable, inject } from '@angular/core';
import { PLATFORM } from './platform-bridge';

export interface SaveMediaRequest {
  path: string;
  filename: string;
  mimeType?: string;
}

/** The user closed the platform save picker without choosing a destination. */
function isMediaSaveCancelled(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('media save cancelled');
}

export class MediaSaveCancelledError extends Error {
  constructor() {
    super('Media save was cancelled');
    this.name = 'MediaSaveCancelledError';
  }
}

/**
 * One business-level media save API with deliberately separate platform transports:
 * browser/PWA keeps native HTTP download semantics; Tauri reuses the Rust media cache, then exposes
 * the cached file through the platform's public-file API.
 */
@Injectable({ providedIn: 'root' })
export class MediaSaveService {
  private readonly platform = inject(PLATFORM);

  async save(request: SaveMediaRequest, taskId = ''): Promise<string | null> {
    try {
      return await this.platform.saveMedia(request, taskId);
    } catch (error) {
      if (isMediaSaveCancelled(error)) throw new MediaSaveCancelledError();
      throw error;
    }
  }
}
