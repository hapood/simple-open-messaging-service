import { inject, Injectable } from '@angular/core';
import { WebdbService } from './webdb.service';

/** Shared conversation database capabilities. Storage owns transactions and
 * account isolation. No list signals, profile consumers, HELLO/feed orchestration,
 * connection recovery, active selection or notification relay belongs here. */
@Injectable({ providedIn: 'root' })
export class ThreadRepository {
  private readonly database = inject(WebdbService);

  getThreads(): ReturnType<WebdbService['getThreads']> {
    return this.database.getThreads();
  }

  getThreadStates(): ReturnType<WebdbService['getThreadStates']> {
    return this.database.getThreadStates();
  }

  projectThreadAttention(
    ...args: Parameters<WebdbService['projectThreadAttention']>
  ): ReturnType<WebdbService['projectThreadAttention']> {
    return this.database.projectThreadAttention(...args);
  }

}
