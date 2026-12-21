import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PLATFORM, type PlatformUpload } from './platform-bridge';
import type { StandardResponse } from './model';
import type { UploadPartResult } from './upload-transport';
import { NativeUploadService } from './native-upload.service';
import { NativeUploadTransport } from './native-upload-transport.service';
import { of, Subject } from 'rxjs';

const resource = {
  path: 'content://provider/document/1',
  name: 'one.jpg',
  mimeType: 'image/jpeg',
  size: 10,
};
const identity = {
  clientMessageId: 'cid',
  partId: 'part',
  position: 0,
  intent: 'IMAGE' as const,
};

describe('native upload invocation ownership', () => {
  const uploadCapability: PlatformUpload = {
    pickPhotos: vi.fn(),
    pickFile: vi.fn(),
  };
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: PLATFORM,
          useValue: { kind: 'android', upload: uploadCapability },
        },
      ],
    }),
  );
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('uses the injected picker and keeps late native callbacks harmless after disposal', async () => {
    const service = TestBed.inject(NativeUploadService);
    const picking = service.pick('image');
    const rejected = expect(picking).rejects.toThrow('disposed');
    expect(uploadCapability.pickPhotos).toHaveBeenCalledOnce();
    const picked = window.__SOMS_UPLOAD_PICKED__!;
    const inspecting = window.__SOMS_UPLOAD_INSPECTING__!;
    TestBed.resetTestingModule();
    await rejected;
    expect(() => picked({ requestId: 'late', items: [] })).not.toThrow();
    expect(() => inspecting({ requestId: 'late' })).not.toThrow();
  });

  it('passes the original resource and stable identity directly to the Channel transport', async () => {
    const upload = vi
      .spyOn(NativeUploadTransport.prototype, 'upload')
      .mockReturnValue(
        of({
          code: 0,
          message: 'success',
          data: { status: 'PREPARED', result: {} },
        }),
      );
    const service = TestBed.inject(NativeUploadService);
    const progress = vi.fn();
    await expect(
      service.upload(resource, identity, progress),
    ).resolves.toMatchObject({ code: 0 });
    expect(upload).toHaveBeenCalledWith(resource, identity, progress);
  });

  it('rejects concurrent execution for the same part and cancels its subscription', async () => {
    const source = new Subject<StandardResponse<UploadPartResult<unknown>>>();
    vi.spyOn(NativeUploadTransport.prototype, 'upload').mockReturnValue(source);
    const service = TestBed.inject(NativeUploadService);
    const running = service.upload(resource, identity);
    const stopped = expect(running).rejects.toThrow();
    await expect(service.upload(resource, identity)).rejects.toThrow(
      'already in progress',
    );
    service.cancel(identity.clientMessageId, identity.partId);
    await stopped;
    expect(source.observed).toBe(false);
  });

  it('keeps equal part IDs in different tasks independent', async () => {
    const first = new Subject<StandardResponse<UploadPartResult<unknown>>>();
    const second = new Subject<StandardResponse<UploadPartResult<unknown>>>();
    vi.spyOn(NativeUploadTransport.prototype, 'upload')
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);
    const service = TestBed.inject(NativeUploadService);
    const one = service.upload(resource, identity);
    const rejected = expect(one).rejects.toThrow();
    const two = service.upload(resource, {
      ...identity,
      clientMessageId: 'other',
    });
    service.cancel(identity.clientMessageId, identity.partId);
    await rejected;
    expect(second.observed).toBe(true);
    second.next({
      code: 0,
      message: '',
      data: { status: 'PREPARED', result: {} },
    });
    await expect(two).resolves.toMatchObject({ code: 0 });
  });
});
