import { Observable, Subject, of, map, startWith, filter, takeUntil } from 'rxjs';
import type { CbBuildInput } from '../app/lib/chat-box/chat-box-scroller';
import type { CbSource, CbSourceWindowRequest, CbDemandResult } from '../app/lib/chat-box/cb-source';
import type { PlainMsg } from '../app/components/message-cards/plain-msg';
import type { TextMessageItem } from '../app/components/message-cards/chat-item';
import { message } from './fixtures';

/** Presentation fixture; message transformation remains in production code. */
export class FiniteWindowSource implements CbSource {
  protected messages: PlainMsg[];
  private readonly changed = new Subject<void>();
  private readonly stopped = new Subject<void>();
  private binding: AbortSignal | null = null;
  private destroyed = false;
  private readonly onAbort = (): void => this.destroy();

  constructor(messages: readonly PlainMsg[]) {
    this.messages = [...messages];
  }

  async loadWindow(request: CbSourceWindowRequest, signal: AbortSignal): Promise<CbBuildInput> {
    this.assertLive();
    signal.throwIfAborted();
    if (this.binding !== null && this.binding !== signal) {
      throw new Error('Finite source cannot be rebound');
    }
    if (this.binding === null) {
      this.binding = signal;
      signal.addEventListener('abort', this.onAbort, { once: true });
    }
    const length = this.messages.length;
    if (request.kind === 'start') {
      const end = Math.min(length, request.count);
      return { older: [], newer: this.messages.slice(0, end), hasOld: false, hasNew: end < length };
    }
    if (request.kind === 'latest') {
      const start = Math.max(0, length - request.count);
      return { older: this.messages.slice(start), newer: [], hasOld: start > 0, hasNew: false };
    }
    const found = this.messages.findIndex(({ data }) =>
      (data.type === 'serverGap' ? data.right : data.msgId) >= request.messageId,
    );
    const split = found < 0 ? length : found;
    const start = Math.max(0, split - request.olderCount);
    const end = Math.min(length, split + request.newerCount + 1);
    return {
      older: this.messages.slice(start, split),
      newer: this.messages.slice(split, end),
      hasOld: start > 0,
      hasNew: end < length,
    };
  }

  requestOlder(cursor: number, count: number): Observable<CbDemandResult> {
    this.assertLive();
    const end = this.messages.findIndex(({ data }) =>
      (data.type === 'serverGap' ? data.right : data.msgId) >= cursor,
    );
    const index = end < 0 ? this.messages.length : end;
    return of(index === 0
      ? { kind: 'boundary' as const }
      : { kind: 'items' as const, items: this.messages.slice(Math.max(0, index - count), index) });
  }

  requestNewer(cursor: number, count: number): Observable<CbDemandResult> {
    this.assertLive();
    return this.changed.pipe(
      startWith(undefined),
      map(() => {
        const index = this.messages.findIndex(({ data }) =>
          (data.type === 'serverGap' ? data.right : data.msgId) > cursor,
        );
        return {
          kind: 'items' as const,
          items: index < 0 ? [] : this.messages.slice(index, index + count),
        };
      }),
      filter((result) => result.items.length > 0),
      takeUntil(this.stopped),
    );
  }

  requestMessagesForEmptyWindow(count: number): Observable<CbDemandResult> {
    return this.requestNewer(0, count);
  }

  pushLive(items: readonly PlainMsg[]): void {
    this.assertLive();
    this.messages.push(...items);
    this.changed.next();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.binding?.removeEventListener('abort', this.onAbort);
    this.stopped.next();
    this.stopped.complete();
    this.changed.complete();
  }

  private assertLive(): void {
    if (this.destroyed) throw new Error('Finite source is destroyed');
    this.binding?.throwIfAborted();
  }
}

export class FiniteMessageSource extends FiniteWindowSource {
  constructor() {
    super(Array.from({ length: 80 }, (_, i) => ({ data: message(i + 1, i % 3 === 0) })));
  }

  append(self = false, mention?: 'me' | 'all'): void {
    const id = this.messages.length + 1;
    this.pushLive([{ data: message(id, self, mention) }]);
  }

  expand(id: number): TextMessageItem | undefined {
    const index = this.messages.findIndex(({ data }) => data.type === 'msg' && data.msgId === id);
    if (index < 0) return undefined;
    const current = this.messages[index].data;
    if (current.type !== 'msg' || current.contentType !== 'PURE_TEXT') return undefined;
    const data: TextMessageItem = {
      ...current,
      text: current.text + '\n' + 'Expanded content for measured layout correction. '.repeat(30),
    };
    this.messages[index] = { data };
    return data;
  }
}
