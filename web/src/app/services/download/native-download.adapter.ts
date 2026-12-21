import { inject, Injectable } from '@angular/core';
import { MediaSaveCancelledError, MediaSaveService } from '../media-save.service';
import { listenEvent, tauriInvoke } from '../platform/internal/native-ipc';
import type {
  DownloadAdapter,
  DownloadRequest,
  DownloadUpdate,
} from './download.contract';

/** Rust owns the transfer; this adapter only forwards progress and consumer cancellation. */
@Injectable({ providedIn: 'root' })
export class NativeDownloadAdapter implements DownloadAdapter {
  readonly managedTasks = true;
  private readonly save = inject(MediaSaveService);

  async download(
    request: DownloadRequest,
    signal: AbortSignal,
    publish: (update: DownloadUpdate) => void,
  ): Promise<void> {
    if (signal.aborted) throw new MediaSaveCancelledError();
    const taskId = crypto.randomUUID();
    let loaded = 0;
    let total: number | null = null;
    let finished = false;
    let unlisten: (() => void) | undefined;
    const abort = () => {
      void tauriInvoke('cancel_media_download', { taskId }).catch(() => undefined);
    };
    publish({ phase: 'downloading', loaded, total, error: null });
    try {
      if (signal.aborted) throw new MediaSaveCancelledError();
      unlisten = await listenEvent<{
        taskId: string;
        loaded: number;
        total: number | null;
      }>('media-download-progress', ({ payload }) => {
        if (payload.taskId !== taskId || signal.aborted || finished) return;
        loaded = payload.loaded;
        total = payload.total;
        publish({ phase: 'downloading', loaded, total, error: null });
      });
      // Registration can finish after cancellation. Release it without starting a save.
      if (signal.aborted) throw new MediaSaveCancelledError();
      signal.addEventListener('abort', abort, { once: true });
      const destination = await this.save.save(request, taskId);
      if (signal.aborted) throw new MediaSaveCancelledError();
      finished = true;
      publish({ phase: 'completed', loaded, total, error: null, destination });
    } finally {
      finished = true;
      signal.removeEventListener('abort', abort);
      unlisten?.();
    }
  }
}
