import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ClientStorage } from './client-storage';
import type { ThreadAttentionProjection } from './client-storage.types';
import { ThreadRepository } from './thread-store.service';
import { createP2PConversation } from './model';
import type {
  ConversationFeedPage,
  ConversationFeedRequest,
} from './conversation/feed-page';
import type { AccountState } from '../../../../shared/account-state';

type ConversationDouble = Partial<
  Pick<
    ClientStorage,
    | 'getThreads'
    | 'readThreadFeedChanges'
    | 'projectThreadAttention'
    | 'readAccountState'
    | 'groupMetaCommitted$'
    | 'stateFeedCommitted$'
    | 'profileWake$'
  >
>;

function makeRepository(double: ConversationDouble): ThreadRepository {
  TestBed.configureTestingModule({
    providers: [{ provide: ClientStorage, useValue: double }],
  });
  return TestBed.inject(ThreadRepository);
}

describe('ThreadRepository facade', () => {
  it('delegates the shared conversation database capabilities', async () => {
    const threads = [
      createP2PConversation({
        threadId: 1,
        account: 'peer',
        publisherNamespaceId: 0,
        profileRev: 1,
      }),
    ];
    const page: ConversationFeedPage = {
      items: threads,
      scannedThrough: 4,
      hasMore: false,
    };
    const request: ConversationFeedRequest = {
      after: 0,
      through: 4,
      take: 20,
    };
    const self = { account: 'me', namespaceId: 0 };
    const projection: ThreadAttentionProjection = {
      threadId: 7,
      lastReadSeq: 3,
      unreadCount: 0,
      lastMessageSeq: null,
      lastMessageStatus: null,
      lastMessagePreview: null,
      lastMessageAt: null,
      lastMessageSenderAccount: null,
      lastMessageSenderNamespaceId: null,
      lastMessageSenderProfileRev: null,
    };
    const state: AccountState = {
      selfProfile: null,
      selfIdentity: null,
      composerDrafts: [],
      threadFeedCursor: 12,
      stateFeedId: 12,
      stateFeedFullThrough: null,
      stateFeedTarget: 12,
      profileNamespaceChangeEndId: null,
      intentRequestEndId: null,
      intentRequestReadId: null,
      intentRequestOptimisticReadId: null,
    };
    const getThreads = vi.fn(async () => threads);
    const readThreadFeedChanges = vi.fn(async () => page);
    const projectThreadAttention = vi.fn(async () => projection);
    const readAccountState = vi.fn(async () => state);
    const groupMetaCommitted$: ClientStorage['groupMetaCommitted$'] =
      new Subject();
    const stateFeedCommitted$: ClientStorage['stateFeedCommitted$'] =
      new Subject();
    const profileWake$: ClientStorage['profileWake$'] = new Subject();
    const repository = makeRepository({
      getThreads,
      readThreadFeedChanges,
      projectThreadAttention,
      readAccountState,
      groupMetaCommitted$,
      stateFeedCommitted$,
      profileWake$,
    });

    await expect(repository.getThreads()).resolves.toBe(threads);
    await expect(repository.readThreadFeedChanges(request)).resolves.toBe(page);
    expect(readThreadFeedChanges).toHaveBeenCalledWith(request);
    await expect(repository.projectThreadAttention(7, self)).resolves.toBe(
      projection,
    );
    expect(projectThreadAttention).toHaveBeenCalledWith(7, self);
    await expect(repository.readCommittedFeedId()).resolves.toBe(12);
    expect(readAccountState).toHaveBeenCalledOnce();
    expect(repository.groupMetaCommitted$).toBe(groupMetaCommitted$);
    expect(repository.stateFeedCommitted$).toBe(stateFeedCommitted$);
    expect(repository.profileWake$).toBe(profileWake$);
  });

  it('reports a zero feed cursor before any account state commit', async () => {
    const repository = makeRepository({
      readAccountState: async () => ({
        selfProfile: null,
        selfIdentity: null,
        composerDrafts: [],
        threadFeedCursor: null,
        stateFeedId: null,
        stateFeedFullThrough: null,
        stateFeedTarget: 0,
        profileNamespaceChangeEndId: null,
        intentRequestEndId: null,
        intentRequestReadId: null,
        intentRequestOptimisticReadId: null,
      }),
    });
    await expect(repository.readCommittedFeedId()).resolves.toBe(0);
  });
});
