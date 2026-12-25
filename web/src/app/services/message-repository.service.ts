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

  commitTargets(...args: Parameters<ClientStorage['putCachedMessages']>) {
    return this.database.putCachedMessages(...args);
  }

  getCachedMessage(threadId: number, seq: number) {
    return this.database.getMessage(threadId, seq);
  }

  readQuoteTarget(...args: Parameters<ClientStorage['readQuoteTarget']>) {
    return this.database.readQuoteTarget(...args);
  }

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

  getMessageEndSeq(
    ...args: Parameters<ClientStorage['getMessageEndSeq']>
  ): ReturnType<ClientStorage['getMessageEndSeq']> {
    return this.database.getMessageEndSeq(...args);
  }

  commitMessagePage(
    ...args: Parameters<ClientStorage['commitMessagePage']>
  ): ReturnType<ClientStorage['commitMessagePage']> {
    return this.database.commitMessagePage(...args);
  }
}
