import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { BrowserSendFiles, SendAttachmentUnavailableError } from './browser-send-files.service';
import { NativeUploadTransport } from './native-upload-transport.service';
import { WebUploadTransport } from './web-upload-transport';
import type { StoredSendFile } from './send-outbox-storage';
import type { StandardResponse } from './model';
import type { UploadPartIdentity, UploadPartResult, UploadProgressHandler } from './upload-transport';

export interface UploadExecutionAdapter {
  prepare(cid: string, files: readonly StoredSendFile[]): Promise<void>;
  part(file: StoredSendFile, identity: UploadPartIdentity): (progress: UploadProgressHandler) => Observable<StandardResponse<UploadPartResult>>;
  release(cid: string): Promise<void>;
  /** Called after consumer subscriptions have been torn down. Never cancels the server batch. */
  stopLocal(cid: string): Promise<void>;
}

export class BrowserUploadExecutionAdapter implements UploadExecutionAdapter {
  private readonly transport: WebUploadTransport;
  constructor(http: HttpClient, private readonly files: BrowserSendFiles) {
    this.transport = new WebUploadTransport(http);
  }
  async prepare(): Promise<void> {}
  part(file: StoredSendFile, identity: UploadPartIdentity) {
    const source = this.files.resolve(file);
    return (progress: UploadProgressHandler) => this.transport.upload(source, identity, progress);
  }
  // Files belong to BrowserSendFiles/outbox, not this transport. HTTP subscriptions own cancellation.
  async release(): Promise<void> {}
  async stopLocal(): Promise<void> {}
}

export class NativeUploadExecutionAdapter implements UploadExecutionAdapter {
  constructor(private readonly transport = new NativeUploadTransport()) {}
  async prepare(cid: string, files: readonly StoredSendFile[]): Promise<void> {
    try {
      await this.transport.prepare(cid, files.map(file => ({ partId: file.partId, path: file.path, size: file.size })));
    } catch (error) {
      if (String(error).includes('Attachment unavailable')) throw new SendAttachmentUnavailableError();
      throw error;
    }
  }
  part(file: StoredSendFile, identity: UploadPartIdentity) {
    return (progress: UploadProgressHandler) => this.transport.upload(file, identity, progress);
  }
  release(cid: string): Promise<void> { return this.transport.release(cid); }
  stopLocal(cid: string): Promise<void> { return this.transport.stopLocal(cid); }
}
