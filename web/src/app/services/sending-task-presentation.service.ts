import { Injectable, computed, inject } from '@angular/core';
import { ThreadSendOutbox } from './thread-send-outbox.service';
import { WebsocketService } from './websocket.service';

/** Independent sending facts; consumers own their display convergence boundary. */
@Injectable({ providedIn: 'root' })
export class SendingTaskPresentation {
  private readonly outbox = inject(ThreadSendOutbox);
  private readonly connection = inject(WebsocketService);

  // Connection loss changes graphics only; durable execution/retry stays in outbox.
  readonly unavailable = computed(() => this.connection.state() !== 'open');

  readonly snapshot = computed(() => {
    const tasks = this.outbox.tasks();
    return {
      messages: tasks.filter((row) => row.execution.kind === 'message'),
      uploads: tasks.filter((row) => row.execution.kind === 'attachment'),
      failures: tasks.filter((row) => row.execution.phase === 'failed'),
    };
  });

  /** Create once per consumer. No conversation preview or rendered-history dependency. */
  selectThread(threadId: number) {
    return computed(() => this.forThread(threadId));
  }

  forThread(threadId: number) {
    const snapshot = this.snapshot();
    const messages = snapshot.messages.filter(
      (row) => row.task.threadId === threadId,
    );
    const uploads = snapshot.uploads.filter(
      (row) => row.task.threadId === threadId,
    );
    return {
      messages,
      uploads,
      publications: this.outbox.published().filter(
        (receipt) => receipt.threadId === threadId,
      ),
      publishedSeq: this.outbox.publishedSequences().get(threadId) ?? 0,
      unavailable: this.unavailable(),
      failedCount: snapshot.failures.filter(
        (row) => row.task.threadId === threadId,
      ).length,
      messageCount: messages.filter(
        (row) => row.execution.phase === 'sending',
      ).length,
      uploadCount: uploads.filter((row) => row.execution.phase === 'sending')
        .length,
    };
  }

  // TODO: Consumers observe independent sending facts. Chatbox submits a change,
  // retains its own applied state and calls check(); compare publication progress
  // against knownLatestItemSeq, never queued/unconsumed latest-seq notifications.
  // Publication ahead of that boundary can update 3dot during scroll animation.
  // Do not fold publications into an awaiting-preview task count or acknowledge
  // them globally from one consumer's conversation preview. Audit retained receipt
  // lifetime in outbox separately without tying execution completion to rendering.
}
