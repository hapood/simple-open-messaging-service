import { Injectable, computed, effect, inject, untracked } from '@angular/core';
import { ThreadSendOutbox } from './thread-send-outbox.service';
import { WebsocketService } from './websocket.service';
import { ThreadRepository } from './thread-store.service';

/** Counts come from one durable-intent projection, never from rendered message cards. */
@Injectable({ providedIn: 'root' })
export class SendingTaskPresentation {
  private readonly outbox = inject(ThreadSendOutbox);
  private readonly connection = inject(WebsocketService);
  private readonly threads = inject(ThreadRepository);
  private readonly previewSequences = computed(
    () =>
      new Map(
        this.threads
          .items()
          .map((item) => [item.threadId, item.lastMessageSeq ?? 0]),
      ),
  );

  constructor() {
    effect(() => {
      const previews = this.previewSequences();
      const published = this.outbox.published();
      // Re-run after durable cleanup too, including when the feed arrived first.
      this.outbox.tasks();
      untracked(() => {
        for (const receipt of published) {
          const seq = previews.get(receipt.threadId) ?? 0;
          if (seq >= receipt.seq)
            this.outbox.acknowledgePreview(receipt.threadId, seq);
        }
      });
    });
  }
  // Connection loss changes graphics only; durable execution/retry state stays owned by the outbox.
  readonly unavailable = computed(() => this.connection.state() !== 'open');

  readonly snapshot = computed(() => {
    const tasks = this.outbox.tasks();
    return {
      messages: tasks.filter((row) => row.execution.kind === 'message'),
      uploads: tasks.filter((row) => row.execution.kind === 'attachment'),
      failures: tasks.filter((row) => row.execution.phase === 'failed'),
    };
  });

  forThread(threadId: number) {
    const snapshot = this.snapshot();
    const messages = snapshot.messages.filter(
      (row) => row.task.threadId === threadId,
    );
    const uploads = snapshot.uploads.filter(
      (row) => row.task.threadId === threadId,
    );
    const previewSeq = this.previewSequences().get(threadId) ?? 0;
    const awaitingPreview = this.outbox
      .published()
      .filter(
        (receipt) => receipt.threadId === threadId && receipt.seq > previewSeq,
      ).length;
    return {
      messages,
      uploads,
      publishedSeq: this.outbox.publishedSequences().get(threadId) ?? 0,
      previewSeq,
      unavailable: this.unavailable(),
      failedCount: snapshot.failures.filter(
        (row) => row.task.threadId === threadId,
      ).length,
      messageCount:
        messages.filter((row) => row.execution.phase === 'sending').length +
        awaitingPreview,
      uploadCount: uploads.filter((row) => row.execution.phase === 'sending')
        .length,
    };
  }
}
