import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from '../platform/internal/native-ipc.test-helper';
import { MediaSaveCancelledError, MediaSaveService } from '../media-save.service';
import { NativeDownloadAdapter } from './native-download.adapter';
import type { DownloadUpdate } from './download.contract';

const request = {
  threadId: 1,
  path: '/uploads/file',
  filename: 'file.bin',
  mimeType: 'application/octet-stream',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('native download adapter lifetime', () => {
  let previousTauri: Window['__TAURI__'];

  beforeEach(() => { previousTauri = window.__TAURI__; });
  afterEach(() => { window.__TAURI__ = previousTauri; });

  function setup() {
    const registration = deferred<() => void>();
    const saved = deferred<string>();
    const unlisten = vi.fn();
    let progress!: (event: { payload: unknown }) => void;
    const listen = vi.fn((_event: string, handler: typeof progress) => {
      progress = handler;
      return registration.promise;
    });
    const invoke = vi.fn(async () => undefined);
    window.__TAURI__ = nativeTauriFixture({
      core: { invoke },
      event: { listen },
    });
    const save = vi.fn((_request: typeof request, _taskId: string) => saved.promise);
    TestBed.configureTestingModule({ providers: [
      { provide: MediaSaveService, useValue: { save } },
    ] });
    const adapter = TestBed.inject(NativeDownloadAdapter);
    const abort = new AbortController();
    const publish = vi.fn<(update: DownloadUpdate) => void>();
    return {
      adapter, abort, publish, save, saved, registration, unlisten, invoke, listen,
      progress: (taskId: string) => progress({ payload: { taskId, loaded: 4, total: 8 } }),
    };
  }

  it('releases late registration without starting a cancelled save', async () => {
    const h = setup();
    const result = h.adapter.download(request, h.abort.signal, h.publish);
    const rejected = expect(result).rejects.toBeInstanceOf(MediaSaveCancelledError);
    h.abort.abort();
    h.registration.resolve(h.unlisten);
    await rejected;
    expect(h.save).not.toHaveBeenCalled();
    expect(h.unlisten).toHaveBeenCalledTimes(1);
    expect(h.publish).toHaveBeenCalledTimes(1);
  });

  it.each(['complete', 'fail', 'cancel'] as const)(
    'ignores queued progress after %s and releases the listener',
    async (ending) => {
      const h = setup();
      const result = h.adapter.download(request, h.abort.signal, h.publish);
      h.registration.resolve(h.unlisten);
      await vi.waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
      const taskId = h.save.mock.calls[0][1];
      h.progress('another-task');
      expect(h.publish).toHaveBeenCalledTimes(1);
      h.progress(taskId);
      expect(h.publish).toHaveBeenLastCalledWith({
        phase: 'downloading', loaded: 4, total: 8, error: null,
      });
      if (ending === 'fail') {
        const rejected = expect(result).rejects.toThrow('save failed');
        h.saved.reject(new Error('save failed'));
        await rejected;
      } else if (ending === 'cancel') {
        const rejected = expect(result).rejects.toBeInstanceOf(MediaSaveCancelledError);
        h.abort.abort();
        expect(h.invoke).toHaveBeenCalledWith('cancel_media_download', { taskId });
        h.saved.resolve('/saved/file');
        await rejected;
      } else {
        h.saved.resolve('/saved/file');
        await result;
        expect(h.publish).toHaveBeenLastCalledWith({
          phase: 'completed', loaded: 4, total: 8, error: null,
          destination: '/saved/file',
        });
      }
      const count = h.publish.mock.calls.length;
      h.progress(taskId);
      expect(h.publish).toHaveBeenCalledTimes(count);
      expect(h.unlisten).toHaveBeenCalledTimes(1);
      h.invoke.mockClear();
      h.abort.abort();
      expect(h.invoke).not.toHaveBeenCalled();
    },
  );

  it('rejects missing native event support before opening a save destination', async () => {
    const h = setup();
    delete window.__TAURI__;
    await expect(h.adapter.download(request, h.abort.signal, h.publish))
      .rejects.toThrow('Tauri bridge is unavailable');
    expect(h.save).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'completed' }));
  });

  it('does not register or publish for an already cancelled request', async () => {
    const h = setup();
    h.abort.abort();
    await expect(h.adapter.download(request, h.abort.signal, h.publish))
      .rejects.toBeInstanceOf(MediaSaveCancelledError);
    expect(h.listen).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });
});
