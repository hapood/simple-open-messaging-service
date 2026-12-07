import { Test, type TestingModule } from '@nestjs/testing';
import { withMessageDigest } from './support/message-fixture.js';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import {
  account,
  accountThreadState,
  groupAccount,
  federationThreadHistoryGap,
  federationThreadSyncState,
  identityNamespace,
  message,
  messageThread,
  relationshipPair,
  threadAudience,
} from '../src/database/schema.js';
import { setLockedP2PPairActiveInTx } from '../src/relationship/shared/p2p-pair-state.js';
import { lockBusinessAccountsInTx } from '../src/common/locks/account-business-lock.js';
import { FederationThreadSyncStateService } from '../src/federation/federation-thread-sync-state.service.js';
import { FederationThreadSourceService } from '../src/federation/federation-thread-source.service.js';
import { GroupRelationshipMutationService } from '../src/group/membership-intent/shared/group-relationship-mutation.service.js';
import { requireThreadContentLockInTx } from '../src/common/locks/thread-content-lock.js';
import { truncateTablesForTest } from './support/truncate';
import type { PendingClientStateFeedUpdate } from '../src/client-state-feed/client-state-feed.service.js';

describe('federation thread synchronization state', () => {
  let mod: TestingModule;
  let database: DatabaseService;
  let states: FederationThreadSyncStateService;
  let threadId: number;
  let namespaceId: number;
  const peerDomain = 'peer.test';

  beforeAll(async () => {
    mod = await Test.createTestingModule({
      imports: [DatabaseModule],
      providers: [FederationThreadSyncStateService],
    }).compile();
    database = mod.get(DatabaseService);
    states = mod.get(FederationThreadSyncStateService);
  });

  afterAll(async () => mod.close());

  beforeEach(async () => {
    await truncateTablesForTest(
      database.pool,
      'TRUNCATE TABLE "Account", "MessageThread" RESTART IDENTITY CASCADE',
    );
    const [existingNamespace] = await database.db
      .select({ id: identityNamespace.id })
      .from(identityNamespace)
      .where(
        and(
          eq(identityNamespace.domain, peerDomain),
          isNull(identityNamespace.retiredAt),
        ),
      )
      .limit(1);
    namespaceId =
      existingNamespace?.id ??
      (
        await database.db
          .insert(identityNamespace)
          .values({
            signingKeyCreatedAt: 1700000000000,
            domain: peerDomain,
            rootPublicKey: Buffer.alloc(32, 2).toString('base64'),
            identityPinnedAt: new Date(),
            active: true,
            trustLevel: 'available',
          })
          .returning({ id: identityNamespace.id })
      )[0].id;
    await database.db
      .update(identityNamespace)
      .set({ active: true, trustLevel: 'available' })
      .where(eq(identityNamespace.id, namespaceId));
    const [thread] = await database.db
      .insert(messageThread)
      .values({
        type: 'P2P',
        authorityNamespaceId: namespaceId,
        updatedAt: new Date(),
      })
      .returning({ id: messageThread.id });
    threadId = thread.id;
  });

  it('does not create synchronization state from an unsolicited content head', async () => {
    await database.db.transaction(async (tx) => {
      const threadLock = await requireThreadContentLockInTx(tx, threadId);
      expect(
        await FederationThreadSyncStateService.updateThreadHeadInTx(tx, {
          threadId,
          namespaceId,
          messageTargetSeq: 3,
          deletionTargetSeq: 1,
          threadLock,
        }),
      ).toBe(false);
    });
    expect(
      await database.db.select().from(federationThreadSyncState),
    ).toHaveLength(0);
    expect(
      await database.db.select().from(federationThreadHistoryGap),
    ).toHaveLength(0);
  });

  it.each([true, false])(
    'serializes authority audience removal with round commits (removal first: %s)',
    async (removalFirst) => {
      const [group] = await database.db
        .insert(groupAccount)
        .values({ account: '!authority' })
        .onConflictDoUpdate({
          target: groupAccount.account,
          set: { updatedAt: new Date() },
        })
        .returning({ id: groupAccount.id });
      await database.db
        .update(messageThread)
        .set({
          type: 'GROUP',
          groupAccount: '!authority',
          groupAccountId: group.id,
          authorityNamespaceId: 0,
        })
        .where(eq(messageThread.id, threadId));
      await database.db.insert(threadAudience).values({
        threadId,
        targetNamespaceId: namespaceId,
        localUserId: null,
      });
      const source = {
        kind: 'GROUP' as const,
        localGroupAuthority: true,
        threadId,
        peerDomain,
        namespaceId,
        demand: { account: '!authority' },
      };
      let ready!: () => void;
      let release!: () => void;
      const locked = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const run = (remove: boolean, first: boolean) =>
        database.db.transaction(async (tx) => {
          const lock = await requireThreadContentLockInTx(tx, threadId);
          if (first) {
            ready();
            await released;
          }
          if (remove) {
            await tx
              .delete(threadAudience)
              .where(eq(threadAudience.threadId, threadId));
          } else {
            await FederationThreadSourceService.assertAudienceInTx(
              lock,
              source,
            );
            await tx
              .update(messageThread)
              .set({ curSeq: 1 })
              .where(eq(messageThread.id, threadId));
          }
        });
      const first = run(removalFirst, true);
      await locked;
      const second = run(!removalFirst, false);
      const result = Promise.allSettled([first, second]);
      release();
      const outcomes = await result;
      expect(outcomes[0].status).toBe('fulfilled');
      expect(outcomes[1].status).toBe(removalFirst ? 'rejected' : 'fulfilled');
      if (outcomes[1].status === 'rejected')
        expect(outcomes[1].reason.message).toContain(
          'no longer has an audience',
        );
      const thread = await database.db.query.messageThread.findFirst({
        where: eq(messageThread.id, threadId),
      });
      expect(thread?.curSeq).toBe(removalFirst ? 0 : 1);
      expect(thread?.authorizationEpoch).toBe(0);
    },
  );

  it.each(['REQUESTED', 'ACCEPTED'] as const)(
    'does not create relationships or projections for a dissolved mirror (%s)',
    async (status) => {
      await database.db
        .update(messageThread)
        .set({
          type: 'GROUP',
          groupAccount: '!dissolved',
          groupDissolvedAt: new Date(),
        })
        .where(eq(messageThread.id, threadId));
      const mutations = new GroupRelationshipMutationService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
      const updates: PendingClientStateFeedUpdate[] = [];
      await database.db.transaction(async (tx) => {
        expect(
          await mutations.writeMemberRelationshipIntentInTx(
            tx,
            threadId,
            99,
            status,
            updates,
          ),
        ).toEqual(new Map());
        expect(
          await mutations.writeGroupRelationshipIntentInTx(
            tx,
            threadId,
            99,
            '',
            status,
            updates,
          ),
        ).toEqual(new Map());
      });
      expect(updates).toEqual([]);
      expect(
        await database.db.query.relationshipPair.findMany({
          where: eq(relationshipPair.threadId, threadId),
        }),
      ).toEqual([]);
      expect(
        await database.db.query.accountThreadState.findMany({
          where: eq(accountThreadState.threadId, threadId),
        }),
      ).toEqual([]);
    },
  );

  async function initializeTail(messageTargetSeq: number): Promise<void> {
    await database.db.transaction((tx) =>
      FederationThreadSyncStateService.reconcileRelationshipAuthorizationInTx(
        tx,
        {
          threadId,
          namespaceId,
          messageTargetSeq,
          deletionTargetSeq: 0,
          reverseEnabled: true,
        },
      ),
    );
  }

  // A partial reverse page, not an authorization advertisement, reserves the
  // local range and persists the remaining lower history gap.
  async function scanReverseTail(
    scannedThrough: number,
    sourceNamespaceId = namespaceId,
  ) {
    const window = await states.resolveReverseWindow(
      threadId,
      sourceNamespaceId,
    );
    expect(window).not.toBeNull();
    await database.db.transaction((tx) =>
      FederationThreadSyncStateService.commitReverseBatchInTx(tx, {
        threadId,
        namespaceId: sourceNamespaceId,
        authorizationEpoch: window!.authorizationEpoch,
        gapId: window!.gapId,
        beforeSeq: window!.beforeSeq,
        scannedThrough,
        throughSeq: window!.throughSeq,
        closesGap: scannedThrough === window!.throughSeq,
        writeMessages: async () => undefined,
      }),
    );
  }

  async function createReader() {
    const [reader] = await database.db
      .insert(account)
      .values({ account: 'window-reader' })
      .returning();
    await database.db.insert(relationshipPair).values({
      kind: 'P2P',
      active: true,
      threadId,
      endpointAType: 'USER',
      endpointAAccount: 'window-reader',
      endpointANamespaceId: 0,
      endpointBType: 'USER',
      endpointBAccount: 'remote',
      endpointBNamespaceId: namespaceId,
      updatedAt: new Date(),
    });
    const [state] = await database.db
      .insert(accountThreadState)
      .values({ accountId: reader.id, threadId })
      .returning();
    return state;
  }

  it('re-enters from the retained remote cursor and reserves history only when a reverse page commits', async () => {
    await database.db
      .update(messageThread)
      .set({ curSeq: 50 })
      .where(eq(messageThread.id, threadId));
    await database.db.insert(message).values(
      withMessageDigest({
        threadId,
        seq: 50,
        originSeq: 50,
        publisherNamespaceId: namespaceId,
        creatorAccount: 'bob',
        profileNamespaceId: namespaceId,
        contentType: 'PURE_TEXT',
        content: JSON.stringify({ text: 'anchor 50' }),
        updatedAt: new Date(),
      }),
    );
    await database.db.insert(federationThreadSyncState).values({
      threadId,
      namespaceId,
      messageTargetSeq: 50,
      messageProcessedThroughSeq: 50,
      deletionTargetSeq: 0,
      deletionProcessedThroughSeq: 0,
      authorizationEpoch: 0,
    });
    await database.db
      .update(messageThread)
      .set({ authorizationEpoch: 1 })
      .where(eq(messageThread.id, threadId));

    await initializeTail(100);
    expect(await states.require(threadId, namespaceId)).toMatchObject({
      messageTargetSeq: 100,
      messageProcessedThroughSeq: 50,
      authorizationEpoch: 1,
    });
    expect(
      await states.resolveReverseWindow(threadId, namespaceId),
    ).toMatchObject({
      authorizationEpoch: 1,
      gapId: null,
      beforeSeq: 101,
      throughSeq: 51,
      messageSeqOffset: null,
    });
    expect(
      await database.db.query.federationThreadHistoryGap.findMany({
        where: eq(federationThreadHistoryGap.threadId, threadId),
      }),
    ).toEqual([]);
    expect(
      await database.db.query.messageThread.findFirst({
        where: eq(messageThread.id, threadId),
      }),
    ).toMatchObject({ curSeq: 50 });

    await scanReverseTail(75);
    expect(
      await database.db.query.federationThreadHistoryGap.findFirst({
        where: eq(federationThreadHistoryGap.threadId, threadId),
      }),
    ).toMatchObject({ startSeq: 51, endSeq: 74, messageSeqOffset: 0 });
    expect(
      await database.db.query.messageThread.findFirst({
        where: eq(messageThread.id, threadId),
      }),
    ).toMatchObject({ curSeq: 100 });
  });

  it.each([false, true])(
    'reserves a reverse tail ahead of the local allocator atomically (rollback: %s)',
    async (rollback) => {
      await database.db
        .update(messageThread)
        .set({ curSeq: 50 })
        .where(eq(messageThread.id, threadId));
      await database.db.insert(federationThreadSyncState).values({
        threadId,
        namespaceId,
        messageTargetSeq: 110,
        messageProcessedThroughSeq: 100,
        authorizationEpoch: 0,
      });
      const commit = database.db.transaction(async (tx) => {
        await FederationThreadSyncStateService.commitReverseBatchInTx(tx, {
          threadId,
          namespaceId,
          authorizationEpoch: 0,
          gapId: null,
          beforeSeq: 111,
          scannedThrough: 106,
          throughSeq: 101,
          closesGap: false,
          writeMessages: async (_lock, resolveOffset) => {
            const offset = await resolveOffset(110);
            expect(offset).toBe(0);
            await tx.insert(message).values(
              withMessageDigest({
                threadId,
                seq: 110 + offset!,
                originSeq: 110,
                publisherNamespaceId: namespaceId,
                creatorAccount: 'bob',
                profileNamespaceId: namespaceId,
                contentType: 'PURE_TEXT',
                content: JSON.stringify({ text: 'resumed tail' }),
                localState: 'STUB',
                updatedAt: new Date(),
              }),
            );
          },
        });
        if (rollback) throw new Error('abort reverse reservation');
      });
      if (rollback)
        await expect(commit).rejects.toThrow('abort reverse reservation');
      else await commit;

      expect(
        await database.db.query.messageThread.findFirst({
          where: eq(messageThread.id, threadId),
        }),
      ).toMatchObject({ curSeq: rollback ? 50 : 110 });
      expect(await states.require(threadId, namespaceId)).toMatchObject({
        messageProcessedThroughSeq: rollback ? 100 : 110,
      });
      const gaps = await database.db.query.federationThreadHistoryGap.findMany({
        where: eq(federationThreadHistoryGap.threadId, threadId),
      });
      const rows = await database.db.query.message.findMany({
        where: eq(message.threadId, threadId),
      });
      if (rollback) {
        expect(gaps).toEqual([]);
        expect(rows).toEqual([]);
      } else {
        expect(gaps).toHaveLength(1);
        expect(gaps[0]).toMatchObject({
          startSeq: 101,
          endSeq: 105,
          messageSeqOffset: 0,
          recoverable: true,
        });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ seq: 110, localState: 'STUB' });
      }
    },
  );

  it('preserves read positions when authorization and advertised targets change', async () => {
    const reader = await createReader();
    expect(reader).toMatchObject({
      lastReadSeq: 0,
      unreadCount: 0,
      previewSeqs: [],
    });
    await database.db
      .update(messageThread)
      .set({ curSeq: 10 })
      .where(eq(messageThread.id, threadId));
    await initializeTail(100);
    const read = () =>
      database.db.query.accountThreadState.findFirst({
        where: eq(accountThreadState.id, reader.id),
      });
    expect(await read()).toMatchObject({ lastReadSeq: 0, unreadCount: 0 });
    await database.db
      .update(accountThreadState)
      .set({ lastReadSeq: 7, unreadCount: 3 })
      .where(eq(accountThreadState.id, reader.id));
    await initializeTail(200);
    expect(await read()).toMatchObject({ lastReadSeq: 7, unreadCount: 3 });
    await database.db
      .update(messageThread)
      .set({ authorizationEpoch: 1, curSeq: 110 })
      .where(eq(messageThread.id, threadId));
    await initializeTail(200);
    expect(await read()).toMatchObject({ lastReadSeq: 7, unreadCount: 3 });
    expect(await states.require(threadId, namespaceId)).toMatchObject({
      messageTargetSeq: 200,
      messageProcessedThroughSeq: 0,
      authorizationEpoch: 1,
    });
    expect(
      await database.db.query.federationThreadHistoryGap.findMany({
        where: eq(federationThreadHistoryGap.threadId, threadId),
      }),
    ).toEqual([]);
    expect(
      await database.db.query.messageThread.findFirst({
        where: eq(messageThread.id, threadId),
      }),
    ).toMatchObject({ curSeq: 110 });
  });

  it('rolls back authorization, lazy gap reservation and the source cursor without changing read positions', async () => {
    const reader = await createReader();
    const rollback = new Error('rollback window');
    await expect(
      database.db.transaction(async (tx) => {
        await FederationThreadSyncStateService.reconcileRelationshipAuthorizationInTx(
          tx,
          {
            threadId,
            namespaceId,
            messageTargetSeq: 100,
            deletionTargetSeq: 0,
            reverseEnabled: true,
          },
        );
        expect(
          await tx.query.accountThreadState.findFirst({
            where: eq(accountThreadState.id, reader.id),
          }),
        ).toMatchObject({ lastReadSeq: 0 });
        await FederationThreadSyncStateService.commitReverseBatchInTx(tx, {
          threadId,
          namespaceId,
          authorizationEpoch: 0,
          gapId: null,
          beforeSeq: 101,
          scannedThrough: 50,
          throughSeq: 1,
          closesGap: false,
          writeMessages: async () => undefined,
        });
        expect(
          await tx.query.federationThreadHistoryGap.findFirst({
            where: eq(federationThreadHistoryGap.threadId, threadId),
          }),
        ).toMatchObject({ startSeq: 1, endSeq: 49 });
        expect(
          await tx.query.messageThread.findFirst({
            where: eq(messageThread.id, threadId),
          }),
        ).toMatchObject({ curSeq: 100 });
        expect(
          await tx.query.federationThreadSyncState.findFirst({
            where: eq(federationThreadSyncState.threadId, threadId),
          }),
        ).toMatchObject({ messageProcessedThroughSeq: 100 });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(
      await database.db.query.accountThreadState.findFirst({
        where: eq(accountThreadState.id, reader.id),
      }),
    ).toMatchObject({ lastReadSeq: 0, unreadCount: 0, previewSeqs: [] });
    expect(
      await database.db.query.federationThreadSyncState.findFirst({
        where: eq(federationThreadSyncState.threadId, threadId),
      }),
    ).toBeUndefined();
    expect(
      await database.db.query.messageThread.findFirst({
        where: eq(messageThread.id, threadId),
      }),
    ).toMatchObject({ curSeq: 0 });
    expect(
      await database.db.query.federationThreadHistoryGap.findMany({
        where: eq(federationThreadHistoryGap.threadId, threadId),
      }),
    ).toEqual([]);
  });

  it('includes the newest advertised message in the reverse window without eagerly reserving a gap', async () => {
    await initializeTail(100);

    await expect(states.require(threadId, namespaceId)).resolves.toMatchObject({
      messageTargetSeq: 100,
      messageProcessedThroughSeq: 0,
      deletionTargetSeq: 0,
      deletionProcessedThroughSeq: 0,
      authorizationEpoch: 0,
    });
    expect(
      await states.resolveReverseWindow(threadId, namespaceId),
    ).toMatchObject({
      gapId: null,
      beforeSeq: 101,
      throughSeq: 1,
      messageSeqOffset: null,
    });
    expect(
      await database.db
        .select()
        .from(federationThreadHistoryGap)
        .where(eq(federationThreadHistoryGap.threadId, threadId)),
    ).toEqual([]);
    expect(
      await database.db.query.messageThread.findFirst({
        where: eq(messageThread.id, threadId),
      }),
    ).toMatchObject({ curSeq: 0 });
  });

  it('commits STUB insertion and reverse gap shrink in one transaction', async () => {
    await initializeTail(100);
    await scanReverseTail(100);
    const window = await states.resolveReverseWindow(threadId, namespaceId);
    expect(window!.gapId).not.toBeNull();
    const writeMessages = vi.fn();

    await database.db.transaction((tx) =>
      FederationThreadSyncStateService.commitReverseBatchInTx(tx, {
        threadId,
        namespaceId,
        authorizationEpoch: 0,
        gapId: window!.gapId,
        beforeSeq: window!.beforeSeq,
        scannedThrough: 50,
        throughSeq: window!.throughSeq,
        closesGap: false,
        writeMessages: async (_lock, resolveOffset) => {
          const offset = await resolveOffset(99);
          expect(offset).toBe(0);
          await tx.insert(message).values(
            withMessageDigest({
              threadId,
              seq: 99,
              originSeq: 99,
              publisherNamespaceId: namespaceId,
              creatorAccount: 'bob',

              profileNamespaceId: namespaceId,
              contentType: 'IMAGE',
              content: JSON.stringify({
                url: `/uploads/msg-assets/aa/aa/${'a'.repeat(64)}`,
                name: 'pending.png',
                w: 1,
                h: 1,
              }),
              localState: 'STUB',
              updatedAt: new Date(),
            }),
          );
          await writeMessages();
        },
      }),
    );

    const [gap] = await database.db
      .select()
      .from(federationThreadHistoryGap)
      .where(eq(federationThreadHistoryGap.id, window!.gapId!));
    expect(gap).toMatchObject({ startSeq: 1, endSeq: 49 });
    await expect(
      database.db.query.message.findFirst({
        where: eq(message.threadId, threadId),
      }),
    ).resolves.toMatchObject({ seq: 99, localState: 'STUB' });
    expect(writeMessages).toHaveBeenCalledOnce();
  });

  it('invalidates buffered facts on P2P deactivation without advancing the epoch on retries', async () => {
    await initializeTail(100);
    await scanReverseTail(100);
    const window = await states.resolveReverseWindow(threadId, namespaceId);
    expect(window!.gapId).not.toBeNull();
    const [pair] = await database.db
      .insert(relationshipPair)
      .values({
        kind: 'P2P',
        endpointAType: 'USER',
        endpointAAccount: 'alice',
        endpointANamespaceId: 0,
        endpointBType: 'USER',
        endpointBAccount: 'bob',
        endpointBNamespaceId: namespaceId,
        threadId,
        active: true,
      })
      .returning();
    const change = (active: boolean, rollback = false) =>
      database.db.transaction(async (tx) => {
        await lockBusinessAccountsInTx(tx, [
          { account: 'alice', profileNamespaceId: 0 },
          { account: 'bob', profileNamespaceId: namespaceId },
        ]);
        await tx.execute(
          sql`SELECT id FROM "RelationshipPair" WHERE id = ${pair.id} FOR NO KEY UPDATE`,
        );
        const changed = await setLockedP2PPairActiveInTx(tx, pair.id, active);
        if (rollback) throw new Error('abort deactivation');
        return changed;
      });
    await expect(change(false, true)).rejects.toThrow('abort deactivation');
    expect(
      (
        await database.db.query.messageThread.findFirst({
          where: eq(messageThread.id, threadId),
        })
      )?.authorizationEpoch,
    ).toBe(0);
    expect(
      (
        await database.db.query.relationshipPair.findFirst({
          where: eq(relationshipPair.id, pair.id),
        })
      )?.active,
    ).toBe(true);
    expect(await change(true)).toBe(false);
    expect(await change(false)).toBe(true);
    expect(await change(false)).toBe(false);
    expect(
      (
        await database.db.query.messageThread.findFirst({
          where: eq(messageThread.id, threadId),
        })
      )?.authorizationEpoch,
    ).toBe(1);
    const writeMessages = vi.fn();

    await expect(
      database.db.transaction((tx) =>
        FederationThreadSyncStateService.commitReverseBatchInTx(tx, {
          threadId,
          namespaceId,
          authorizationEpoch: 0,
          gapId: window!.gapId,
          beforeSeq: window!.beforeSeq,
          scannedThrough: 50,
          throughSeq: window!.throughSeq,
          closesGap: false,
          writeMessages,
        }),
      ),
    ).rejects.toThrow('federation round authorization epoch changed');

    expect(writeMessages).not.toHaveBeenCalled();
    const [gap] = await database.db
      .select()
      .from(federationThreadHistoryGap)
      .where(eq(federationThreadHistoryGap.id, window!.gapId!));
    expect(gap).toMatchObject({ startSeq: 1, endSeq: 99 });
    expect(await states.require(threadId, namespaceId)).toMatchObject({
      messageProcessedThroughSeq: 100,
    });
    expect(
      await database.db.query.messageThread.findFirst({
        where: eq(messageThread.id, threadId),
      }),
    ).toMatchObject({ federationRoundsEnabled: false, authorizationEpoch: 1 });
    expect(await change(true)).toBe(true);
    expect(
      await database.db.query.messageThread.findFirst({
        where: eq(messageThread.id, threadId),
      }),
    ).toMatchObject({ federationRoundsEnabled: true, authorizationEpoch: 1 });
    await expect(change(false, true)).rejects.toThrow('abort deactivation');
    expect(
      await database.db.query.messageThread.findFirst({
        where: eq(messageThread.id, threadId),
      }),
    ).toMatchObject({ federationRoundsEnabled: true, authorizationEpoch: 1 });
  });

  it('deletes the final gap when closing the last interval', async () => {
    await initializeTail(2);
    await scanReverseTail(2);
    const window = await states.resolveReverseWindow(threadId, namespaceId);
    expect(window!.gapId).not.toBeNull();

    await database.db.transaction((tx) =>
      FederationThreadSyncStateService.commitReverseBatchInTx(tx, {
        threadId,
        namespaceId,
        authorizationEpoch: 0,
        gapId: window!.gapId,
        beforeSeq: window!.beforeSeq,
        scannedThrough: 1,
        throughSeq: window!.throughSeq,
        closesGap: true,
        writeMessages: async () => undefined,
      }),
    );

    await expect(
      states.resolveReverseWindow(threadId, namespaceId),
    ).resolves.toBeNull();
    const gaps = await database.db
      .select()
      .from(federationThreadHistoryGap)
      .where(eq(federationThreadHistoryGap.threadId, threadId));
    expect(gaps).toEqual([]);
  });

  it('rejects a missing state instead of fabricating zero cursors', async () => {
    await expect(states.require(threadId, namespaceId)).rejects.toThrow(
      `federated thread ${threadId} has no synchronization state`,
    );
  });

  it('keeps equal sequence numbers from two publishers of one thread independent', async () => {
    const [other] = await database.db
      .insert(identityNamespace)
      .values({
        signingKeyCreatedAt: 1700000000000,
        domain: `other-${Date.now()}.test`,
        rootPublicKey: Buffer.alloc(32, 7).toString('base64'),
        identityPinnedAt: new Date(),
      })
      .returning({ id: identityNamespace.id });
    for (const sourceNamespaceId of [namespaceId, other.id]) {
      await database.db.transaction((tx) =>
        FederationThreadSyncStateService.reconcileRelationshipAuthorizationInTx(
          tx,
          {
            threadId,
            namespaceId: sourceNamespaceId,
            messageTargetSeq: 10,
            deletionTargetSeq: 2,
            reverseEnabled: false,
          },
        ),
      );
      if (sourceNamespaceId === namespaceId)
        await database.db.transaction((tx) =>
          FederationThreadSyncStateService.advanceMessageProcessedThroughInTx(
            tx,
            threadId,
            10,
            10,
            sourceNamespaceId,
          ),
        );
    }
    expect(await states.require(threadId, namespaceId)).toMatchObject({
      messageProcessedThroughSeq: 10,
    });
    expect(await states.require(threadId, other.id)).toMatchObject({
      messageProcessedThroughSeq: 0,
      deletionProcessedThroughSeq: 0,
    });
    await database.db.transaction((tx) =>
      FederationThreadSyncStateService.advanceDeletionProcessedThroughInTx(
        tx,
        threadId,
        2,
        2,
        namespaceId,
      ),
    );
    expect(await states.require(threadId, other.id)).toMatchObject({
      deletionProcessedThroughSeq: 0,
    });
    const restarted = new FederationThreadSyncStateService(database);
    expect(await restarted.require(threadId, namespaceId)).toMatchObject({
      messageProcessedThroughSeq: 10,
      deletionProcessedThroughSeq: 2,
    });
    expect(await restarted.require(threadId, other.id)).toMatchObject({
      messageProcessedThroughSeq: 0,
      deletionProcessedThroughSeq: 0,
    });
  });

  it.each(['commit', 'unavailable'])(
    'isolates reverse gaps when one publisher completes via %s',
    async (mode) => {
      const [other] = await database.db
        .insert(identityNamespace)
        .values({
          signingKeyCreatedAt: 1700000000000,
          domain: `gap-${Date.now()}-${mode}.test`,
          rootPublicKey: Buffer.alloc(32, mode === 'commit' ? 8 : 9).toString(
            'base64',
          ),
          identityPinnedAt: new Date(),
        })
        .returning({ id: identityNamespace.id });
      for (const sourceNamespaceId of [namespaceId, other.id])
        await database.db.transaction((tx) =>
          FederationThreadSyncStateService.reconcileRelationshipAuthorizationInTx(
            tx,
            {
              threadId,
              namespaceId: sourceNamespaceId,
              messageTargetSeq: 10,
              deletionTargetSeq: 0,
              reverseEnabled: true,
            },
          ),
        );
      // Both unscanned tails have a null gap ID. Commit a partial page for
      // each publisher to exercise isolation of actual persisted reservations.
      for (const sourceNamespaceId of [namespaceId, other.id]) {
        expect(
          await states.resolveReverseWindow(threadId, sourceNamespaceId),
        ).toMatchObject({ gapId: null, beforeSeq: 11, throughSeq: 1 });
        await scanReverseTail(10, sourceNamespaceId);
      }
      const first = await states.resolveReverseWindow(threadId, namespaceId);
      const second = await states.resolveReverseWindow(threadId, other.id);
      expect(first!.gapId).not.toBeNull();
      expect(second!.gapId).not.toBeNull();
      expect(first!.gapId).not.toBe(second!.gapId);
      expect(first!.messageSeqOffset).toBe(0);
      expect(second!.messageSeqOffset).toBe(10);
      await database.db.transaction<unknown>((tx) =>
        mode === 'commit'
          ? FederationThreadSyncStateService.commitReverseBatchInTx(tx, {
              threadId,
              namespaceId,
              authorizationEpoch: 0,
              gapId: first!.gapId,
              beforeSeq: first!.beforeSeq,
              scannedThrough: 1,
              throughSeq: 1,
              closesGap: true,
              writeMessages: async () => undefined,
            })
          : FederationThreadSyncStateService.markReverseGapUnavailableInTx(tx, {
              threadId,
              namespaceId,
              authorizationEpoch: 0,
              gapId: first!.gapId,
              beforeSeq: first!.beforeSeq,
            }),
      );
      await expect(
        states.resolveReverseWindow(threadId, namespaceId),
      ).resolves.toBeNull();
      expect(
        await states.resolveReverseWindow(threadId, other.id),
      ).toMatchObject({
        gapId: second!.gapId,
        beforeSeq: 10,
        throughSeq: 1,
        messageSeqOffset: 10,
      });
    },
  );
});
