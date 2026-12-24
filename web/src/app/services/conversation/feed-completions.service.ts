import { DestroyRef, inject, Injectable } from '@angular/core';
import { map, mergeMap, Subject } from 'rxjs';
import { AppDataLifetime } from '../app-data-lifetime.service';
import type { CommittedThreadFeed } from '../committed-feed-contract';

/** Renderer completion port. Platform adapters admit account-owned commits;
 * conversation consumers receive only durable coordinates, never row snapshots. */
@Injectable({ providedIn: 'root' })
export class ConversationFeedCompletions {
  private readonly lifetime = inject(AppDataLifetime);
  private readonly commits = new Subject<CommittedThreadFeed>();
  readonly committed$ = this.commits.pipe(map(commit => commit.feedId));
  readonly heads$ = this.commits.pipe(mergeMap(commit => commit.heads ?? []));

  constructor() {
    const stop = () => this.commits.complete();
    this.lifetime.signal.addEventListener('abort', stop, { once: true });
    inject(DestroyRef).onDestroy(() => {
      this.lifetime.signal.removeEventListener('abort', stop);
      stop();
    });
  }

  deliver(commit: CommittedThreadFeed): void {
    if (!this.lifetime.signal.aborted) this.commits.next(commit);
  }
}
