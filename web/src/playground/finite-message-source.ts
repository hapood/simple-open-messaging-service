import { Observable, Subject, of, map, startWith, filter } from 'rxjs';
import type { CbItem } from '../app/lib/chat-box/chat-box-scroller';
import type {
  CbSource,
  CbSourceWindowRequest,
  CbDemandResult,
} from '../app/lib/chat-box/cb-source';
import type { TextMessageItem } from '../app/components/message-cards/chat-item';
import { message } from './fixtures';

/**
 * Finite chronological window for presentation scenes. It implements only the
 * scroll kernel's source contract; album grouping and scroll correction stay in
 * production code.
 */
export class FiniteWindowSource<T> implements CbSource<T> {
  protected rows: CbItem<T>[];
  private readonly changed = new Subject<void>();
  constructor(rows: CbItem<T>[]) {
    this.rows = rows;
  }
  private slice(start: number, end: number): CbItem<T>[] {
    return this.rows.slice(start, end).map((row) => ({
      ...row,
      ...(row.id === this.rows[0]?.id
        ? { boundary: 'oldest' as const }
        : row.id === this.rows.at(-1)?.id
          ? { boundary: 'newest' as const }
          : {}),
    }));
  }
  async loadWindow(request: CbSourceWindowRequest): Promise<CbItem<T>[]> {
    if (request.kind === 'around') {
      const index = this.rows.findIndex((row) => row.id === request.messageId);
      return this.slice(
        Math.max(0, index - request.olderCount),
        index + request.newerCount + 1,
      );
    }
    return request.kind === 'start'
      ? this.slice(0, request.count)
      : this.slice(
          Math.max(0, this.rows.length - request.count),
          this.rows.length,
        );
  }
  requestOlder(cursor: number, count: number) {
    const index = this.rows.findIndex((row) => row.id === cursor);
    return of<CbDemandResult<T>>(
      index <= 0
        ? { kind: 'boundary' }
        : {
            kind: 'items',
            items: this.slice(Math.max(0, index - count), index),
          },
    );
  }
  requestNewer(cursor: number, count: number): Observable<CbDemandResult<T>> {
    return this.changed.pipe(
      startWith(undefined),
      map(() => {
        const index = this.rows.findIndex((row) => row.id === cursor) + 1;
        return {
          kind: 'items' as const,
          items: this.slice(index, index + count),
        };
      }),
      filter((result) => result.items.length > 0),
    );
  }
  requestMessagesForEmptyWindow(count: number) {
    return this.requestNewer(0, count);
  }
  pushLive(items: CbItem<T>[]) {
    this.rows.push(...items);
    this.changed.next();
  }
  destroy() {
    this.changed.complete();
  }
}

/** Finite presentation fixture, with no accounts, persistence, transport or send lifecycle. */
export class FiniteMessageSource extends FiniteWindowSource<TextMessageItem> {
  constructor() {
    super(
      Array.from({ length: 80 }, (_, i) => ({
        id: i + 1,
        data: message(i + 1, i % 3 === 0),
      })),
    );
  }
  append(self = false, mention?: 'me' | 'all') {
    const id = this.rows.length + 1;
    this.pushLive([{ id, data: message(id, self, mention) }]);
  }
  expand(id: number): TextMessageItem | undefined {
    const index = this.rows.findIndex((row) => row.id === id);
    if (index < 0) return undefined;
    const data = {
      ...this.rows[index].data,
      text:
        this.rows[index].data.text +
        '\n' +
        'Expanded content for measured layout correction. '.repeat(30),
    };
    this.rows[index] = { id, data };
    return data;
  }
}
