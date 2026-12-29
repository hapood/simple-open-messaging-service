import { computed, signal } from '@angular/core';
import { uuid } from '../../lib/uuid';
import type { NativeUploadSelection } from '../../services/native-upload.service';

export interface PastePanelItem {
  id: string;
  name: string;
  size: number;
  previewUrl?: string;
}

export type ThreadPasteItem = PastePanelItem &
  (
    | { source: 'web'; file: File; fingerprint: string }
    | { source: 'native'; selection: NativeUploadSelection }
  );

/** Owns paste deduplication and preview-URL lifetime independently of sending.
 * TODO: Move this queue into the Chatbox file-paste dialog with its preview and
 * send actions; no text editor belongs there. Pure text stays in composer.
 * Dialog destruction and Chatbox rebind release unsubmitted resources through
 * normal dialog ownership, not Workspace/composer-specific paste cleanup.
 * take transfers ownership to send admission; dialog cleanup must not discard
 * resources already transferred to the sending workflow. */
export class ThreadPasteQueueController {
  constructor(private readonly discardNative: (partId: string) => void) {}

  readonly items = signal<ThreadPasteItem[]>([]);
  readonly open = computed(() => this.items().length > 0);

  appendWeb(files: readonly File[]): void {
    const existing = new Set(
      this.items()
        .filter((item) => item.source === 'web')
        .map((item) => item.fingerprint),
    );
    const additions: ThreadPasteItem[] = [];
    for (const file of files) {
      const fingerprint = `${file.name}:${file.type}:${file.size}:${file.lastModified}`;
      if (existing.has(fingerprint)) continue;
      existing.add(fingerprint);
      additions.push({
        id: `web:${fingerprint}:${uuid()}`,
        source: 'web',
        file,
        fingerprint,
        name: file.name,
        size: file.size,
        previewUrl: file.type.startsWith('image/')
          ? URL.createObjectURL(file)
          : undefined,
      });
    }
    this.items.update((items) => [...items, ...additions]);
  }

  appendNative(files: readonly NativeUploadSelection[]): void {
    const existing = new Set(
      this.items()
        .filter((item) => item.source === 'native')
        .map((item) => item.selection.partId),
    );
    const additions = files
      .filter((selection) => {
        if (existing.has(selection.partId)) return false;
        existing.add(selection.partId);
        return true;
      })
      .map(
        (selection): ThreadPasteItem => ({
          id: `native:${selection.partId}`,
          source: 'native',
          selection,
          name: selection.name,
          size: selection.size,
          previewUrl: selection.preview ?? undefined,
        }),
      );
    this.items.update((items) => [...items, ...additions]);
  }

  remove(id: string): void {
    const item = this.items().find((candidate) => candidate.id === id);
    if (!item) return;
    this.items.update((items) =>
      items.filter((candidate) => candidate.id !== id),
    );
    this.release(item);
  }

  take(): ThreadPasteItem[] {
    const items = this.items();
    this.items.set([]);
    return items;
  }

  cancel(): void {
    // Detach ownership before releasing resources: callbacks may enqueue new items
    // or reenter cleanup. Neither must release the same batch twice or lose new work.
    const items = this.take();
    for (const item of items) this.release(item);
  }

  release(item: ThreadPasteItem): void {
    if (item.source === 'native') this.discardNative(item.selection.partId);
    else if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }
}
