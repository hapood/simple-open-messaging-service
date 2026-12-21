import { Injectable, inject } from '@angular/core';
import { ClientStorage } from './client-storage';

/**
 * Shared message database capabilities used by binding sources.
 * No UI state, network scheduler, history-head mirror or event relay lives here.
 * Storage owns transactions, session epochs, range merging and tomb suppression.
 * Source owns query policy and transport orchestration.
 */
@Injectable({ providedIn: 'root' })
export class MessageRepository {
  private readonly database = inject(ClientStorage);

  queryCachedMessages(
    ...args: Parameters<ClientStorage['queryCachedMessages']>
  ): ReturnType<ClientStorage['queryCachedMessages']> {
    return this.database.queryCachedMessages(...args);
  }

  getMessageRanges(
    ...args: Parameters<ClientStorage['getMessageRanges']>
  ): ReturnType<ClientStorage['getMessageRanges']> {
    return this.database.getMessageRanges(...args);
  }

  getMessageHead(
    ...args: Parameters<ClientStorage['getMessageHead']>
  ): ReturnType<ClientStorage['getMessageHead']> {
    return this.database.getMessageHead(...args);
  }

  commitMessagePage(
    ...args: Parameters<ClientStorage['commitBrowserMessagePage']>
  ): ReturnType<ClientStorage['commitBrowserMessagePage']> {
    return this.database.commitBrowserMessagePage(...args);
  }

  putCachedMessages(
    ...args: Parameters<ClientStorage['putCachedMessages']>
  ): ReturnType<ClientStorage['putCachedMessages']> {
    return this.database.putCachedMessages(...args);
  }

  getMessageByOrigin(
    ...args: Parameters<ClientStorage['getMessageByOrigin']>
  ): ReturnType<ClientStorage['getMessageByOrigin']> {
    return this.database.getMessageByOrigin(...args);
  }

  getMessage(
    ...args: Parameters<ClientStorage['getMessage']>
  ): ReturnType<ClientStorage['getMessage']> {
    return this.database.getMessage(...args);
  }

  getMessageDeletions(
    ...args: Parameters<ClientStorage['getMessageDeletions']>
  ): ReturnType<ClientStorage['getMessageDeletions']> {
    return this.database.getMessageDeletions(...args);
  }

  deleteByThread(threadId: number): Promise<void> {
    return this.database.deleteMessagesByThread(threadId);
  }

}
