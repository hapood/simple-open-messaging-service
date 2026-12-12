import { Injectable, inject } from '@angular/core';
import { WebdbService } from './webdb.service';

/**
 * Shared message database capabilities used by binding sources.
 * No UI state, network scheduler, history-head mirror or event relay lives here.
 * Storage owns transactions, session epochs, range merging and tomb suppression.
 * Source owns query policy and transport orchestration.
 */
@Injectable({ providedIn: 'root' })
export class MessageRepository {
  private readonly database = inject(WebdbService);

  queryCachedMessages(
    ...args: Parameters<WebdbService['queryCachedMessages']>
  ): ReturnType<WebdbService['queryCachedMessages']> {
    return this.database.queryCachedMessages(...args);
  }

  getMessageRanges(
    ...args: Parameters<WebdbService['getMessageRanges']>
  ): ReturnType<WebdbService['getMessageRanges']> {
    return this.database.getMessageRanges(...args);
  }

  getMessageHead(
    ...args: Parameters<WebdbService['getMessageHead']>
  ): ReturnType<WebdbService['getMessageHead']> {
    return this.database.getMessageHead(...args);
  }

  commitMessagePage(
    ...args: Parameters<WebdbService['commitBrowserMessagePage']>
  ): ReturnType<WebdbService['commitBrowserMessagePage']> {
    return this.database.commitBrowserMessagePage(...args);
  }

  putCachedMessages(
    ...args: Parameters<WebdbService['putCachedMessages']>
  ): ReturnType<WebdbService['putCachedMessages']> {
    return this.database.putCachedMessages(...args);
  }

  getMessageByOrigin(
    ...args: Parameters<WebdbService['getMessageByOrigin']>
  ): ReturnType<WebdbService['getMessageByOrigin']> {
    return this.database.getMessageByOrigin(...args);
  }

  getMessage(
    ...args: Parameters<WebdbService['getMessage']>
  ): ReturnType<WebdbService['getMessage']> {
    return this.database.getMessage(...args);
  }

  getMessageDeletions(
    ...args: Parameters<WebdbService['getMessageDeletions']>
  ): ReturnType<WebdbService['getMessageDeletions']> {
    return this.database.getMessageDeletions(...args);
  }

  deleteByThread(threadId: number): Promise<void> {
    return this.database.deleteMessagesByThread(threadId);
  }

}
