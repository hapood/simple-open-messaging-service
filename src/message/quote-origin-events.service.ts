import { Injectable } from '@nestjs/common';
import { Observable, Subject, concatMap, filter, takeWhile } from 'rxjs';

export interface QuoteOrigin {
  threadId: number;
  namespaceId: number;
  originSeq: number;
}

/** Inclusive publisher coordinates, including scanned positions with no row. */
interface OriginScan {
  threadId: number;
  namespaceId: number;
  first: number;
  last: number;
}

@Injectable()
export class QuoteOriginEventsService {
  private readonly commits = new Subject<OriginScan>();

  publishCommitted(scan: OriginScan): void {
    this.commits.next(scan);
  }

  observe(
    target: QuoteOrigin,
    authorized: () => Promise<boolean>,
  ): Observable<QuoteOrigin> {
    const { threadId, namespaceId, originSeq } = target;
    return new Observable((sink) => {
      sink.add(
        this.commits
          .pipe(
            filter(
              (scan) =>
                scan.threadId === threadId &&
                scan.namespaceId === namespaceId &&
                scan.first <= originSeq &&
                originSeq <= scan.last,
            ),
            concatMap(authorized),
            takeWhile((allowed) => allowed),
          )
          .subscribe({
            next: () => sink.next(target),
            complete: () => sink.complete(),
            error: (error: unknown) => sink.error(error),
          }),
      );
      // The first wake is the readiness barrier. Even a synchronous commit
      // triggered by its consumer must already have a listener.
      sink.next(target);
    });
  }
}
