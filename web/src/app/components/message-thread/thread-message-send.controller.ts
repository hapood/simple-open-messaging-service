import { firstValueFrom } from 'rxjs';
import { withMessageContentQuote } from '../../../../../shared/message-content-quote';
import { stringifyTextMessageContent } from '../../../../../shared/text-message-content';
import type { ChatSendIntent } from '../../lib/chat-input/chat-input.component';
import { assertPublicationReceipt } from '../../services/message-publication';
import type { MsgService } from '../../services/message.service';
import type { StandardResponse } from '../../services/model';
import type { StoredNonMediaSendContent } from '../../services/send-outbox-storage';
import type { SessionLifecycleService } from '../../services/session-lifecycle.service';
import type { ThreadSendOutbox } from '../../services/thread-send-outbox.service';

export interface ThreadMessageSendHost {
  threadId(): number | undefined;
  captureQuote(): { seq?: number } | null;
  acknowledgeQuote(quote: { seq?: number } | null): void;
  newClientMessageId(): string;
  surfaceFailure(response: StandardResponse<unknown>, threadId: number): void;
}

export interface ExplicitTextAdmissionOptions {
  readonly quoteSeq?: number;
  readonly clientMessageId?: string;
  readonly threadId?: number;
}

/** Non-media admission and execution. No rendered message or history mutation participates. */
export class ThreadMessageSendController {
  constructor(
    private readonly messages: MsgService,
    private readonly host: ThreadMessageSendHost,
    private readonly outbox: ThreadSendOutbox,
    private readonly lifecycle: SessionLifecycleService,
  ) {}

  async text(
    text: string,
    explicit?: ExplicitTextAdmissionOptions,
  ): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    const capturedQuote = explicit ? null : this.host.captureQuote();
    const quoteSeq = explicit?.quoteSeq ?? capturedQuote?.seq;
    const content = stringifyTextMessageContent({ text: trimmed });
    await this.admit(
      {
        type: 'PURE_TEXT',
        content:
          quoteSeq === undefined
            ? content
            : withMessageContentQuote(content, { seq: quoteSeq }),
      },
      explicit ? undefined : () => this.host.acknowledgeQuote(capturedQuote),
      explicit?.clientMessageId,
      explicit?.threadId,
    );
  }

  async link(generationId: string): Promise<void> {
    await this.admit({ type: 'LINK', generationId });
  }

  async contact(
    contact: Extract<ChatSendIntent, { kind: 'contact' }>,
  ): Promise<void> {
    await this.admit({ type: 'CONTACT_CARD', target: contact.target });
  }

  private async admit(
    item: StoredNonMediaSendContent,
    admitted?: () => void,
    explicitClientMessageId?: string,
    explicitThreadId?: number,
  ): Promise<void> {
    const threadId = explicitThreadId ?? this.host.threadId();
    if (threadId === undefined)
      throw new Error('No conversation bound for admission');
    const scope = this.lifecycle.capture();
    const task = {
      clientMessageId: explicitClientMessageId ?? this.host.newClientMessageId(),
      threadId,
      item,
    };
    await this.outbox.enqueue(task);
    this.lifecycle.assertCurrent(scope);
    admitted?.();
    void this.execute(task);
  }

  async execute(task: {
    clientMessageId: string;
    threadId: number;
    item: StoredNonMediaSendContent;
  }): Promise<void> {
    const scope = this.lifecycle.capture();
    try {
      this.lifecycle.assertCurrent(scope);
      const response = await firstValueFrom(this.messages.sendIntent(task));
      this.lifecycle.assertCurrent(scope);
      if (response.code !== 0) {
        this.outbox.setPhase(task.clientMessageId, 'failed');
        this.host.surfaceFailure(response, task.threadId);
      } else {
        const receipt = response.data?.message;
        assertPublicationReceipt(receipt, task.clientMessageId, task.threadId);
        await this.outbox.confirmPublished(receipt);
      }
    } catch {
      if (this.lifecycle.isCurrent(scope))
        this.outbox.setPhase(task.clientMessageId, 'failed');
    }
  }
}
