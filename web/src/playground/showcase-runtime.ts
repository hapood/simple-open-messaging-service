import { Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';
import type { ChatItemData } from '../app/components/message-cards/chat-item';
import type { ConversationItem } from '../app/services/model';
import type {
  MessageThreadLiveCallbacks,
  MessageThreadSource,
} from '../app/components/message-thread/message-thread-adapter';
import { FiniteWindowSource } from './finite-message-source';
import { showcaseMessage } from './showcase-fixtures';
import { playgroundAvatars } from './playground-avatars';
import { requireTextMessageContent } from '../../../shared/text-message-content';
import type { ThreadAuthor } from '../../../shared/thread-author';
import type { StoredNonMediaSendContent } from '../app/services/send-outbox-storage';

class ShowcaseSource
  extends FiniteWindowSource<ChatItemData>
  implements MessageThreadSource
{
  constructor(
    rows: readonly ChatItemData[],
    private readonly lastReadSeq: number,
  ) {
    super(rows.map((data) => ({ id: data.msgId!, data })));
  }
  async prepareEntry() {
    return {
      lastReadSeq: this.lastReadSeq,
      hasCachedMessages: this.rows.length > 0,
      hasCachedHead: true,
      seamReady: true,
      empty: this.rows.length === 0,
    };
  }
}

/** Fixture facts only. Production owns window selection, grouping, measurement and scrolling. */
@Injectable()
export class ShowcaseRuntime {
  readonly conversation = signal<ConversationItem | undefined>(undefined);
  readonly historyHead$ = new Subject<{
    threadId: number;
    seq: number;
    author: ThreadAuthor;
  }>();
  private rows: readonly ChatItemData[] = [];
  private source?: ShowcaseSource;
  private callbacks?: MessageThreadLiveCallbacks;

  reset(conversation: ConversationItem, rows: readonly ChatItemData[]): void {
    this.source = undefined;
    this.callbacks = undefined;
    this.rows = rows;
    this.conversation.set({
      ...conversation,
      messageEndSeq: rows.at(-1)?.msgId ?? 0,
    });
  }

  createSource = (
    _conversation: ConversationItem,
    _entry: number,
    callbacks: MessageThreadLiveCallbacks,
  ): MessageThreadSource => {
    this.callbacks = callbacks;
    this.source = new ShowcaseSource(this.rows, this.rows.at(-1)?.msgId ?? 0);
    return this.source;
  };

  async sendIntent(task: {
    clientMessageId: string;
    threadId: number;
    item: StoredNonMediaSendContent;
  }) {
    if (task.item.type !== 'PURE_TEXT' && task.item.type !== 'CONTACT_CARD')
      throw new Error('Unsupported showcase publication type');
    const seq = (this.rows.at(-1)?.msgId ?? 0) + 1;
    const text =
      task.item.type === 'PURE_TEXT'
        ? requireTextMessageContent(task.item.content).text
        : JSON.stringify({
            account: task.item.target.account,
            domain: 'soms.example',
            publicKey: 'demo-noah-public-key',
            displayName: task.item.target.account,
            bio: 'Federation sync',
            avatar: playgroundAvatars[task.item.target.account.toLowerCase()],
          });
    this.append([
      {
        ...showcaseMessage(
          seq,
          'Alice',
          text,
          '10:24',
          this.conversation()?.type === 'GROUP',
        ),
        contentType: task.item.type,
        threadId: task.threadId,
      },
    ]);
    return {
      code: 0,
      data: {
        message: {
          threadId: task.threadId,
          seq,
          clientMessageId: task.clientMessageId,
        },
      },
    };
  }

  announce(seq: number, account: string): void {
    const threadId = this.conversation()?.threadId;
    if (threadId !== undefined)
      this.historyHead$.next({
        threadId,
        seq,
        author: { account, namespaceId: 0 },
      });
  }

  append(rows: readonly ChatItemData[]): void {
    const covered = this.callbacks?.onHistoryIntervalStarted?.();
    const previous = this.rows.at(-1)?.msgId;
    this.rows = [...this.rows, ...rows];
    this.source?.pushLive(rows.map((data) => ({ id: data.msgId!, data })));
    if (rows.length) {
      covered?.(rows[0].msgId!, rows.at(-1)!.msgId!);
      this.callbacks?.onNewerAvailable(rows.at(-1)!.msgId!, previous);
    }
  }
}
