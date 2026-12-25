import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { DialogRef } from '../../services/dialog-lifecycle';
import { DialogService } from '../../services/dialog.service';
import { ClientStorage } from '../../services/client-storage';
import { MessageRepository } from '../../services/message-repository.service';
import { MsgService } from '../../services/message.service';
import { ThreadSendOutbox } from '../../services/thread-send-outbox.service';
import { HttpItemSource } from '../message-thread/http-item-source';
import type { GalleryOpenRequest } from './gallery-open-request';
import { gallerySlides, type GallerySlide } from './gallery-media';
import { GalleryViewerComponent } from './gallery-viewer.component';

@Component({
  selector: 'app-gallery-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GalleryViewerComponent],
  providers: [DialogService],
  template: `
    @for (page of pages(); track page) {
      <app-gallery-viewer
        [slides]="page.slides"
        [startIndex]="page.index"
        [threadId]="request().threadId"
        (close)="ref.close()"
        (openDownloads)="dialogs.openDownloads()"
      />
    }
  `,
})
export class GalleryDialogComponent {
  readonly request = input.required<GalleryOpenRequest>();
  readonly ref = inject(DialogRef);
  readonly dialogs = inject(DialogService);
  readonly pages = signal<{ slides: GallerySlide[]; index: number }[]>([]);
  private readonly viewer = viewChild(GalleryViewerComponent);
  private readonly repository = inject(MessageRepository);
  private readonly storage = inject(ClientStorage);
  private readonly outbox = inject(ThreadSendOutbox);
  private readonly messages = inject(MsgService);

  requestBack(): void {
    const viewer = this.viewer();
    if (viewer) viewer.requestBack();
    else this.ref.close();
  }

  ngOnInit(): void {
    const { threadId, seqs, selectedSeq, attachment } = this.request();
    const { signal } = this.ref;
    if (signal.aborted) return;
    const source = new HttpItemSource(
      threadId,
      this.repository,
      this.outbox,
      signal,
      this.storage.tombstoneCommitted$,
      this.messages,
    );
    const removed = new Set<number>();
    source.tombs.subscribe((batch) => {
      for (const seq of batch.keys()) if (seqs.includes(seq)) removed.add(seq);
      const page = this.pages()[0];
      if (!page) return;
      const slides = page.slides.filter((item) => !removed.has(item.seq));
      if (slides.length === page.slides.length) return;
      if (!slides.length) return this.ref.close();
      // A new PhotoSwipe instance discards all index-keyed media and player state.
      const current = this.viewer()?.current();
      const at =
        current && page.slides.includes(current)
          ? page.slides.indexOf(current)
          : page.index;
      const before = page.slides
        .slice(0, at)
        .filter((item) => !removed.has(item.seq)).length;
      this.pages.set([{ slides, index: Math.min(before, slides.length - 1) }]);
    });
    void source
      .readTargets(seqs, signal)
      .then((rows) => {
        if (signal.aborted) return;
        const slides = rows
          .filter((row) => !removed.has(row.seq))
          .flatMap(gallerySlides);
        const index = slides.findIndex(
          (item) => item.seq === selectedSeq && item.attachment === attachment,
        );
        if (index < 0) return this.ref.close();
        this.pages.set([{ slides, index }]);
      })
      .catch(() => {
        if (!signal.aborted) this.ref.close();
      });
  }
}
