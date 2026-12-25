import { Injectable, signal } from '@angular/core';
import { of, Subject } from 'rxjs';
import type { ConversationItem, Message } from '../app/services/model';
import type { MessageRange } from '../app/services/message-range';
import type { MsgService } from '../app/services/message.service';
import { fixtureMessage } from './fixtures';
import { playgroundAvatars } from './playground-avatars';
import { requireTextMessageContent } from '../../../shared/text-message-content';
import type { ThreadAuthor } from '../../../shared/thread-author';

/** A local committed history. Production HttpItemSource owns decoding and paging. */
@Injectable()
export class ShowcaseRuntime {
  readonly conversation = signal<ConversationItem | undefined>(undefined);
  readonly historyHead$ = new Subject<{
    threadId: number;
    seq: number;
    author: ThreadAuthor;
  }>();
  readonly appended = new Subject<number>();
  private rows: readonly Message[] = [];

  reset(conversation: ConversationItem, rows: readonly Message[]): void {
    this.rows = rows;
    this.conversation.set({
      ...conversation,
      messageEndSeq: rows.at(-1)?.seq ?? 0,
    });
  }

  async getMessageEndSeq(threadId: number): Promise<number> {
    return this.conversation()?.threadId === threadId
      ? (this.rows.at(-1)?.seq ?? 0)
      : 0;
  }

  async getMessageRanges(threadId: number): Promise<MessageRange[]> {
    const right = await this.getMessageEndSeq(threadId);
    return right ? [{ threadId, left: 0, right, state: 'LOCAL_COVERED' }] : [];
  }

  async queryCachedMessages(
    threadId: number,
    order: 'asc' | 'desc',
    take: number,
    anchor?: number,
  ): Promise<Message[]> {
    const rows = this.rows.filter(
      (row) =>
        row.threadId === threadId &&
        (anchor === undefined ||
          (order === 'asc' ? row.seq > anchor : row.seq < anchor)),
    );
    return (order === 'asc' ? rows : rows.reverse()).slice(0, take);
  }

  async getCachedMessage(threadId: number, seq: number) {
    return this.rows.find(
      (row) => row.threadId === threadId && row.seq === seq,
    );
  }

  sendIntent({
    item,
    threadId,
    clientMessageId,
  }: Parameters<MsgService['sendIntent']>[0]) {
    if (item.type !== 'PURE_TEXT' && item.type !== 'CONTACT_CARD')
      throw new Error('Unsupported showcase publication type');
    if (threadId !== this.conversation()?.threadId)
      throw new Error('Inactive showcase thread');
    const seq = (this.rows.at(-1)?.seq ?? 0) + 1;
    const content =
      item.type === 'PURE_TEXT'
        ? requireTextMessageContent(item.content)
        : {
            account: item.target.account,
            domain: 'soms.example',
            publicKey: 'demo-noah-public-key',
            displayName: item.target.account,
            bio: 'Federation sync',
            avatar: playgroundAvatars[item.target.account.toLowerCase()],
          };
    this.append([
      fixtureMessage(seq, 'Alice', item.type, content, 1735727040000, threadId),
    ]);
    return of({
      code: 0,
      data: { message: { threadId, seq, clientMessageId } },
    });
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

  append(rows: readonly Message[]): void {
    const last = rows.at(-1);
    if (!last) return;
    this.rows = [...this.rows, ...rows];
    this.appended.next(last.seq);
  }
}
