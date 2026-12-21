import type { DownloadAdapter, DownloadRequest } from './download.contract';

/** Executes synchronously while the originating click still holds user activation. */
export class BrowserDownloadAdapter implements DownloadAdapter {
  readonly managedTasks = false;
  download(request: DownloadRequest, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const anchor = document.createElement('a');
    anchor.href = request.path;
    anchor.download = request.filename;
    anchor.rel = 'noopener';
    anchor.hidden = true;
    document.body.appendChild(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
    }
    return Promise.resolve();
  }
}
