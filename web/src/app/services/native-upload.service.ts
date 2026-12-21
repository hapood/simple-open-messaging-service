import { DestroyRef, inject, Injectable } from '@angular/core';
import { Subject, firstValueFrom, takeUntil } from 'rxjs';
import { injectPlatform } from './platform-bridge';
import { UnsupportedCapabilityError } from './platform/unsupported-capability-error';
import {
  NativeUploadTransport,
  type NativeUploadResource,
} from './native-upload-transport.service';
import type { UploadPartIdentity } from './upload-transport';
import { uuid } from '../lib/uuid';

export interface NativeUploadSelection {
  partId: string;
  path: string;
  kind: 'image' | 'video' | 'file';
  name: string;
  mimeType: string;
  size: number;
  w: number;
  h: number;
  duration: number;
  preview: string | null;
}

export const NATIVE_PICK_INSPECTION_TIMEOUT_MS = 30_000;

/** OS selection metadata and native transport subscriptions, never authoritative task state. */
@Injectable({ providedIn: 'root' })
export class NativeUploadService {
  private readonly platform = injectPlatform();
  private pendingPick?: {
    requestId: string;
    resolve: (items: NativeUploadSelection[]) => void;
    reject: (reason: Error) => void;
    timer?: ReturnType<typeof setTimeout>;
  };
  private readonly transport = new NativeUploadTransport();
  private readonly active = new Map<
    string,
    { partId: string; cancel: Subject<void> }
  >();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      const pending = this.pendingPick;
      this.pendingPick = undefined;
      if (pending?.timer) clearTimeout(pending.timer);
      pending?.reject(new Error('Upload owner disposed'));
      for (const entry of this.active.values()) {
        entry.cancel.next();
        entry.cancel.complete();
      }
    });
    window.__SOMS_UPLOAD_PICKED__ = ({ requestId, items }) => {
      const pending = this.pendingPick;
      if (!pending || pending.requestId !== requestId) return;
      if (pending.timer) clearTimeout(pending.timer);
      this.pendingPick = undefined;
      pending.resolve(items);
    };
    window.__SOMS_UPLOAD_INSPECTING__ = ({ requestId }) => {
      const pending = this.pendingPick;
      if (!pending || pending.requestId !== requestId || pending.timer) return;
      pending.timer = setTimeout(() => {
        if (this.pendingPick !== pending) return;
        this.pendingPick = undefined;
        pending.reject(new Error('File inspection timed out'));
      }, NATIVE_PICK_INSPECTION_TIMEOUT_MS);
    };
  }

  supported(): boolean {
    return this.platform.kind === 'android';
  }

  pick(kind: 'image' | 'file'): Promise<NativeUploadSelection[]> {
    if (!this.supported())
      return Promise.reject(new UnsupportedCapabilityError('upload.pick'));
    if (this.pendingPick) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      const requestId = uuid();
      this.pendingPick = { requestId, resolve, reject };
      try {
        const upload = this.platform.upload;
        if (kind === 'image') upload.pickPhotos(requestId);
        else upload.pickFile(requestId);
      } catch (error) {
        this.pendingPick = undefined;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  upload<T>(
    resource: NativeUploadResource,
    identity: UploadPartIdentity,
    progress?: (loaded: number, total: number) => void,
  ): Promise<T> {
    const key = JSON.stringify([identity.clientMessageId, identity.partId]);
    if (this.active.has(key))
      return Promise.reject(new Error('upload already in progress'));
    const entry = { partId: identity.partId, cancel: new Subject<void>() };
    this.active.set(key, entry);
    return firstValueFrom(
      this.transport
        .upload(resource, identity, progress)
        .pipe(takeUntil(entry.cancel)),
    )
      .then((result) => result as T)
      .finally(() => {
        if (this.active.get(key) === entry) this.active.delete(key);
      });
  }

  cancel(clientMessageId: string, partId: string): void {
    const entry = this.active.get(JSON.stringify([clientMessageId, partId]));
    entry?.cancel.next();
    entry?.cancel.complete();
  }

  discard(partId: string): void {
    for (const entry of this.active.values()) {
      if (entry.partId !== partId) continue;
      entry.cancel.next();
      entry.cancel.complete();
    }
  }
}
