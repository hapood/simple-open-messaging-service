// Unit tests for MessageService.attachMediaStatus — the bulk readiness decision that backs the
// query-messages mediaStatus field + mounted-message media-status endpoint. Drizzle is mocked.
import { describe, it, expect, vi } from 'vitest';
import type { Mock } from 'vitest';
import {
  derivePreview,
  MessageService,
  stripMessageId,
} from './message.service.js';
import {
  MESSAGE_PROFILE_WORK_COMMITTED,
  type MessageProfileWorkCommittedEvent,
} from './message-profile-work.event.js';
import type { Message } from './message.service.js';
import type { ContentType } from '../database/enums.js';

describe('derivePreview', () => {
  it('uses one file-set label for every multi-file message', () => {
    expect(
      derivePreview(
        'GALLERY',
        JSON.stringify({ items: [{ kind: 'FILE' }, { kind: 'FILE' }] }),
      ),
    ).toBe('[File set · 2]');
    expect(
      derivePreview(
        'GALLERY',
        JSON.stringify({ items: [{ kind: 'IMAGE' }, { kind: 'VIDEO' }] }),
      ),
    ).toBe('[File set · 2]');
  });
});

function unexpectedQuery(name: string) {
  return vi.fn(() => {
    throw new Error(`Unexpected database query: ${name}`);
  });
}

function databaseMock(queries: {
  message?: Mock<(...args: unknown[]) => unknown>;
  mediaMessage?: Mock<(...args: unknown[]) => unknown>;
  mediaAsset?: Mock<(...args: unknown[]) => unknown>;
  pendingMedia?: Mock<(...args: unknown[]) => unknown>;
  fileSyncProgress?: Mock<(...args: unknown[]) => unknown>;
  user?: Mock<(...args: unknown[]) => unknown>;
  execute?: Mock<(...args: unknown[]) => unknown>;
}) {
  return {
    db: {
      query: {
        profileTable: {
          findMany: async () => {
            const rows = (await (
              queries.user ?? unexpectedQuery('profileTable.findMany')
            )()) as Array<{ name: string }>;
            return rows.map((row: { name: string }) => ({
              ...row,
              displayName: row.name,
              profileRev: 1,
            }));
          },
        },
        message: {
          findMany: queries.message ?? unexpectedQuery('message.findMany'),
        },
        messageAsset: {
          findMany:
            queries.mediaMessage ?? unexpectedQuery('messageAsset.findMany'),
        },
        mediaAsset: {
          findMany:
            queries.mediaAsset ?? unexpectedQuery('mediaAsset.findMany'),
        },
        pendingMedia: {
          findMany:
            queries.pendingMedia ?? unexpectedQuery('pendingMedia.findMany'),
        },
        fileSyncProgress: {
          findMany:
            queries.fileSyncProgress ??
            unexpectedQuery('fileSyncProgress.findMany'),
        },
        account: {
          findMany: queries.user ?? unexpectedQuery('account.findMany'),
        },
      },
      execute: queries.execute ?? unexpectedQuery('execute'),
    },
  };
}

/** Minimal persisted Message row with the database's READY default. */
function mk(
  p: Partial<Message> & { id: bigint; seq: number; content: string },
): Message {
  return {
    threadId: 1,
    creatorAccount: 'alice',
    profileNamespaceId: 0,
    publisherNamespaceId: 0,
    profileRev: 1,
    contentType: 'IMAGE' as ContentType,
    createdAt: new Date(),
    updatedAt: new Date(),
    isDeleted: false,
    localState: 'READY',
    ...p,
  } as Message;
}

const DIG = 'a'.repeat(64); // 64 lowercase hex (sha256) — matches extractDigests' CAS regex
const D2 = 'b'.repeat(64);
const url = (d: string): string =>
  `/uploads/msg-assets/${d.slice(0, 2)}/${d.slice(2, 4)}/${d}`;

describe('stripMessageId author projection namespace', () => {
  it('keeps creator coordinates distinct for a publisher-owned and a foreign subject', () => {
    const ownSubject = stripMessageId(
      mk({
        id: 1n,
        seq: 1,
        content: '{"text":"hello"}',
        profileNamespaceId: 0,
        publisherNamespaceId: 7,
      }),
    );
    const foreignSubject = stripMessageId(
      mk({
        id: 2n,
        seq: 2,
        content: '{"text":"hello"}',
        profileNamespaceId: 7,
        publisherNamespaceId: 7,
      }),
    );

    // The creator keeps the stored subject namespace so clients can join
    // roster members and profile caches in the publisher-scoped space.
    expect(ownSubject.creator).toEqual({ account: 'alice', namespaceId: 0 });
    expect(foreignSubject.creator).toEqual({
      account: 'alice',
      namespaceId: 7,
    });
    expect(ownSubject.profileNamespaceId).toBe(0);
    expect(foreignSubject.profileNamespaceId).toBe(7);
    expect(ownSubject.publisherNamespaceId).toBe(7);
    expect(foreignSubject.publisherNamespaceId).toBe(7);
    expect(ownSubject).not.toHaveProperty('id');
    expect(ownSubject).not.toHaveProperty('creatorAccount');
  });

  it('addresses a publisher-owned remote author by the stored subject namespace', () => {
    const result = stripMessageId(
      mk({
        id: 1n,
        seq: 1,
        content: '{}',
        profileNamespaceId: 0,
        publisherNamespaceId: 7,
      }),
    );

    expect(result.creator?.namespaceId).toBe(0);
    expect(result.namespaceId).toBe(0);
  });

  it('uses namespace zero for a local publisher and author', () => {
    const result = stripMessageId(
      mk({
        id: 1n,
        seq: 1,
        content: '{}',
        profileNamespaceId: 0,
        publisherNamespaceId: 0,
      }),
    );
    expect(result.creator?.namespaceId).toBe(0);
  });

  it('rejects a row without an author instead of emitting a nullable creator', () => {
    const corrupted = mk({ id: 1n, seq: 1, content: '{}' });
    // Simulate invalid runtime data; typed database rows cannot omit their author.
    Reflect.set(corrupted, 'creatorAccount', null);
    expect(() => stripMessageId(corrupted)).toThrow('message has no author');
  });

  it('uses the stored subject namespace independently of the message source', () => {
    const result = stripMessageId(
      mk({
        id: 1n,
        seq: 1,
        content: '{}',
        profileNamespaceId: 7,
        publisherNamespaceId: 11,
      }),
    );

    expect(result.creator?.namespaceId).toBe(7);
  });
});

function selectBuilder<T>(result: T, resolvesAtLimit = false) {
  const promise = Promise.resolve(result);
  const builder = {
    from: () => builder,
    innerJoin: () => builder,
    where: () => builder,
    limit: () => (resolvesAtLimit ? promise : builder),
    then: promise.then.bind(promise),
  };
  return builder;
}

describe('MessageService committed profile work', () => {
  it('emits profile hints after writeSystemMessage commits', async () => {
    const emit = vi.fn();
    const tx = {};
    const svc = new MessageService(
      {
        db: {
          transaction: vi.fn(async (work) => work(tx)),
          select: vi.fn().mockReturnValue(
            selectBuilder(
              [
                {
                  type: 'P2P',
                  groupAccount: null,
                },
              ],
              true,
            ),
          ),
        },
      } as never,
      {} as never,
      {} as never,
      { emit } as never,
    );
    const systemContent: {
      type: 'FRIEND_ADDED';
      participants: [
        {
          account: string;
          publisherNamespaceId: number;
          profileNamespaceId: number;
          profileRev: number;
        },
        {
          account: string;
          publisherNamespaceId: number;
          profileNamespaceId: number;
          profileRev: number;
        },
      ];
    } = {
      type: 'FRIEND_ADDED' as const,
      participants: [
        {
          account: 'alice',
          publisherNamespaceId: 7,
          profileNamespaceId: 7,
          profileRev: 3,
        },
        {
          account: 'bob',
          publisherNamespaceId: 0,
          profileNamespaceId: 0,
          profileRev: 2,
        },
      ],
    };
    vi.spyOn(svc, 'writeSystemMessageInTx').mockResolvedValue({
      messageId: 1n,
      message: {
        threadId: 9,
        seq: 4,
        profileRev: 0,
        creator: { account: '$system', namespaceId: 0 },
        publisherNamespaceId: 7,
        contentType: 'SYSTEM',
        content: JSON.stringify(systemContent),
        isDeleted: false,
        localState: 'READY',
      } as never,
    });

    await svc.writeSystemMessage(9, systemContent);

    expect(emit).toHaveBeenCalledOnce();
    const event = emit.mock.calls[0][1] as MessageProfileWorkCommittedEvent;
    expect(event.demands).toEqual([
      {
        publisherNamespaceId: 7,
        lookup: 'ACCOUNT_PROFILE',
        target: { profileNamespaceId: 7, account: 'alice', rev: 3 },
      },
    ]);
    expect(event.evidenceProjections).toEqual([]);
  });

  it('emits collected profile work for a committed remote-author message', async () => {
    const emit = vi.fn();
    const svc = new MessageService(
      {
        db: {
          select: vi.fn().mockReturnValue(
            selectBuilder(
              [
                {
                  type: 'P2P',
                  groupAccount: null,
                },
              ],
              true,
            ),
          ),
        },
      } as never,
      {} as never,
      {} as never,
      { emit } as never,
    );

    await (
      svc as unknown as {
        publishCommittedProfileWork(message: unknown): Promise<void>;
      }
    ).publishCommittedProfileWork({
      threadId: 9,
      seq: 4,
      profileRev: 3,
      creator: { account: 'alice', namespaceId: 7 },
      publisherNamespaceId: 7,
      contentType: 'PURE_TEXT',
      content: JSON.stringify({ text: 'hello' }),
      isDeleted: false,
      localState: 'READY',
    });

    expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0][0]).toBe(MESSAGE_PROFILE_WORK_COMMITTED);
    const event = emit.mock.calls[0][1] as MessageProfileWorkCommittedEvent;
    expect(event.demands).toEqual([
      {
        publisherNamespaceId: 7,
        lookup: 'ACCOUNT_PROFILE',
        target: { profileNamespaceId: 7, account: 'alice', rev: 3 },
      },
    ]);
    expect(event.evidenceProjections).toEqual([
      {
        profile: {
          publisherNamespaceId: 7,
          profileNamespaceId: 7,
          account: 'alice',
          rev: 3,
        },
        lookup: 'ACCOUNT_PROFILE',
        projection: { threadId: 9, messageSeq: 4 },
      },
    ]);
  });
});

describe('MessageService.queryClientMessagePage', () => {
  it.each([
    { anchorNamespaceId: 3, anchorOriginSeq: 4 },
    { anchorNamespaceId: 0, anchorOriginSeq: 104 },
    { anchorSeq: 104 },
  ])('resolves an anchor in the history snapshot: %j', async (anchor) => {
    const target = mk({
      id: 104n,
      seq: 104,
      contentType: 'PURE_TEXT',
      content: '{"text":"target"}',
    });
    const tx = {
      select: vi
        .fn()
        .mockReturnValueOnce(
          selectBuilder(
            [{ clearedSeq: 100, visibleThroughSeq: 150, currentEnd: 200 }],
            true,
          ),
        )
        .mockReturnValueOnce(selectBuilder([])),
      query: {
        message: {
          findFirst: vi.fn().mockResolvedValue({ seq: 104 }),
          findMany: vi.fn().mockResolvedValue([target]),
        },
      },
    };
    const transaction = vi.fn((work) => work(tx));
    const svc = new MessageService(
      {
        db: {
          transaction,
          query: {
            messageAsset: { findMany: vi.fn().mockResolvedValue([]) },
            mediaAsset: { findMany: vi.fn().mockResolvedValue([]) },
            fileSyncProgress: { findMany: vi.fn().mockResolvedValue([]) },
          },
        },
      } as never,
      {} as never,
      {} as never,
    );
    const page = await svc.queryClientMessagePage(7, {
      threadId: 1,
      take: 1,
      ...anchor,
    });
    expect(page.resolvedAnchorSeq).toBe(104);
    expect(page.items.flatMap((item) => item.kind === 'message' ? [item.message.seq] : [])).toEqual([104]);
    expect(page.scannedThrough).toBe(101);
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    expect(tx.query.message.findFirst).toHaveBeenCalledOnce();
  });

  it('returns no resolved coordinate for a missing or invisible anchor', async () => {
    const tx = {
      select: vi
        .fn()
        .mockReturnValue(
          selectBuilder(
            [{ clearedSeq: 100, visibleThroughSeq: 150, currentEnd: 200 }],
            true,
          ),
        ),
      query: {
        message: {
          findFirst: vi.fn().mockResolvedValue(undefined),
          findMany: vi.fn(),
        },
      },
    };
    const svc = new MessageService(
      { db: { transaction: vi.fn((work) => work(tx)) } } as never,
      {} as never,
      {} as never,
    );
    const page = await svc.queryClientMessagePage(7, {
      threadId: 1,
      anchorNamespaceId: 3,
      anchorOriginSeq: 4,
      take: 1,
    });
    expect(page.resolvedAnchorSeq).toBeNull();
    expect(page.items).toEqual([]);
    expect(tx.query.message.findMany).not.toHaveBeenCalled();
  });

  it('returns authoritative recovery cursors before querying an out-of-range before cursor', async () => {
    const tx = {
      select: vi.fn().mockReturnValue(
        selectBuilder(
          [
            {
              clearedSeq: 9,
              visibleThroughSeq: null,
              currentEnd: 50,
            },
          ],
          true,
        ),
      ),
      query: { message: { findMany: vi.fn() } },
    };
    const svc = new MessageService(
      {
        db: { transaction: vi.fn((work) => work(tx)) },
      } as never,
      {} as never,
      {} as never,
    );

    await expect(
      svc.queryClientMessagePage(7, {
        threadId: 1,
        before: 9,
        take: 3,
      }),
    ).rejects.toMatchObject({
      bizCode: 30006,
      data: { resumeAfter: 9, resumeBefore: 51 },
    });
    expect(tx.query.message.findMany).not.toHaveBeenCalled();
  });

  it('selects messages, visibility, scan metadata, and full intersecting gaps in one snapshot', async () => {
    const rows = [
      mk({
        id: 11n,
        seq: 11,
        contentType: 'PURE_TEXT',
        content: JSON.stringify({ text: 'eleven' }),
      }),
    ];
    const tx = {
      select: vi
        .fn()
        .mockReturnValueOnce(
          selectBuilder(
            [
              {
                clearedSeq: 9,
                visibleThroughSeq: 45,
                currentEnd: 50,
              },
            ],
            true,
          ),
        )
        .mockReturnValueOnce(
          selectBuilder([
            {
              leftExclusive: 4,
              rightInclusive: 25,
              messageSeqOffset: 10,
              state: 'PENDING',
            },
            {
              leftExclusive: 30,
              rightInclusive: 50,
              messageSeqOffset: 10,
              state: 'UNAVAILABLE',
            },
          ]),
        ),
      query: { message: { findMany: vi.fn().mockResolvedValue(rows) } },
    };
    const transaction = vi.fn(async (work, config) => {
      expect(config).toEqual({
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      return work(tx);
    });
    const svc = new MessageService(
      {
        db: {
          transaction,
          query: {
            profileTable: { findMany: vi.fn().mockResolvedValue([]) },
            message: { findMany: vi.fn() },
            messageAsset: { findMany: vi.fn().mockResolvedValue([]) },
            mediaAsset: { findMany: vi.fn().mockResolvedValue([]) },
            fileSyncProgress: { findMany: vi.fn().mockResolvedValue([]) },
            account: { findMany: vi.fn().mockResolvedValue([]) },
          },
        },
      } as never,
      {} as never,
      {} as never,
    );

    const page = await svc.queryClientMessagePage(7, {
      threadId: 1,
      after: 10,
      through: 20,
      take: 3,
    });

    expect(page.items.flatMap((item) => item.kind === 'message' ? [item.message.seq] : [])).toEqual([11]);
    expect(page.items.filter((item) => item.kind === 'gap')).toEqual([
      { kind: 'gap', left: 14, right: 20, recoverable: true },
    ]);
    expect(page.scannedThrough).toBe(20);
    expect(page.hasMore).toBe(false);
    expect(transaction).toHaveBeenCalledOnce();
  });

  it('reports the clipped request end for a completed page in both directions', async () => {
    // The viewer sees through 45 while the thread reached 50 and 9 seqs are cleared.
    // A request beyond those bounds completes at the visible end; the caller classifies
    // the remainder from hasMore and its request parameters, never from item endpoints.
    const pageTx = (rows: Message[]) => ({
      select: vi
        .fn()
        .mockReturnValueOnce(
          selectBuilder(
            [{ clearedSeq: 9, visibleThroughSeq: 45, currentEnd: 50 }],
            true,
          ),
        )
        .mockReturnValueOnce(selectBuilder([])),
      query: { message: { findMany: vi.fn().mockResolvedValue(rows) } },
    });
    const service = (tx: ReturnType<typeof pageTx>) =>
      new MessageService(
        {
          db: {
            transaction: vi.fn((work) => work(tx)),
            query: {
              profileTable: { findMany: vi.fn().mockResolvedValue([]) },
              messageAsset: { findMany: vi.fn().mockResolvedValue([]) },
              mediaAsset: { findMany: vi.fn().mockResolvedValue([]) },
              fileSyncProgress: { findMany: vi.fn().mockResolvedValue([]) },
              account: { findMany: vi.fn().mockResolvedValue([]) },
            },
          },
        } as never,
        {} as never,
        {} as never,
      );

    const newerTx = pageTx([
      mk({
        id: 20n,
        seq: 20,
        contentType: 'PURE_TEXT',
        content: JSON.stringify({ text: 'twenty' }),
      }),
    ]);
    const newer = await service(newerTx).queryClientMessagePage(7, {
      threadId: 1,
      after: 10,
      through: 60,
      take: 50,
    });
    expect(
      newer.items.flatMap((item) => item.kind === 'message' ? [item.message.seq] : []),
    ).toEqual([20]);
    expect(newer.scannedThrough).toBe(45);
    expect(newer.hasMore).toBe(false);
    expect(newer.resolvedAnchorSeq).toBeNull();

    const olderTx = pageTx([]);
    const older = await service(olderTx).queryClientMessagePage(7, {
      threadId: 1,
      before: 46,
      through: 1,
      take: 50,
    });
    expect(older.items).toEqual([]);
    expect(older.scannedThrough).toBe(10);
    expect(older.hasMore).toBe(false);
  });

  it('rejects a selected message that overlaps a gap from the same snapshot', async () => {
    const tx = {
      select: vi
        .fn()
        .mockReturnValueOnce(
          selectBuilder(
            [
              {
                clearedSeq: null,
                visibleThroughSeq: null,
                currentEnd: 50,
              },
            ],
            true,
          ),
        )
        .mockReturnValueOnce(
          selectBuilder([
            {
              leftExclusive: 14,
              rightInclusive: 20,
              messageSeqOffset: 0,
              state: 'PENDING',
            },
          ]),
        ),
      query: {
        profileTable: { findMany: vi.fn().mockResolvedValue([]) },
        message: {
          findMany: vi.fn().mockResolvedValue([
            mk({
              id: 15n,
              seq: 15,
              contentType: 'PURE_TEXT',
              content: JSON.stringify({ text: 'invalid overlap' }),
            }),
          ]),
        },
      },
    };
    const svc = new MessageService(
      {
        db: {
          transaction: vi.fn((work) => work(tx)),
        },
      } as never,
      {} as never,
      {} as never,
    );

    await expect(
      svc.queryClientMessagePage(7, {
        threadId: 1,
        after: 10,
        through: 20,
        take: 3,
      }),
    ).rejects.toThrow('message 1:15 overlaps a history gap');
  });
});

describe('MessageService.attachMediaStatus', () => {
  it('returns [] for empty input', async () => {
    const store = {
      mediaMessage: { findMany: vi.fn() },
      mediaAsset: { findMany: vi.fn() },
    };
    const svc = new MessageService(
      databaseMock({
        fileSyncProgress: vi.fn().mockResolvedValue([]),
        mediaMessage: store.mediaMessage.findMany,
        mediaAsset: store.mediaAsset.findMany,
      }) as never,
      {} as never,
      {} as never,
    );
    expect(await svc.attachMediaStatus([])).toEqual([]);
    expect(store.mediaMessage.findMany).not.toHaveBeenCalled();
  });

  it('a non-media message (no digest) is ready', async () => {
    const store = {
      mediaMessage: { findMany: vi.fn().mockResolvedValue([]) },
      mediaAsset: { findMany: vi.fn() },
    };
    const svc = new MessageService(
      databaseMock({
        fileSyncProgress: vi.fn().mockResolvedValue([]),
        mediaMessage: store.mediaMessage.findMany,
        mediaAsset: store.mediaAsset.findMany,
      }) as never,
      {} as never,
      {} as never,
    );
    const out = await svc.attachMediaStatus([
      mk({ id: 1n, seq: 5, contentType: 'PURE_TEXT', content: 'hello' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].mediaStatus).toBe('ready');
    expect('sv' in out[0]).toBe(false);
    expect('id' in out[0]).toBe(false); // id is stripped (throughput side-channel)
  });

  it.each([
    { seq: 4, author: 'Alice', body: 'original' },
    { originSeq: 4, digest: 'd'.repeat(64) },
  ])(
    'projects inline quote %j to client coordinates while stripping internal fields',
    async (quote) => {
      const store = {
        mediaMessage: { findMany: vi.fn().mockResolvedValue([]) },
        mediaAsset: { findMany: vi.fn() },
      };
      const svc = new MessageService(
        databaseMock({
          fileSyncProgress: vi.fn().mockResolvedValue([]),
          mediaMessage: store.mediaMessage.findMany,
          mediaAsset: store.mediaAsset.findMany,
        }) as never,
        {} as never,
        {} as never,
      );
      const content = JSON.stringify({
        text: 'reply',
        quote,
      });
      const input = mk({
        id: 9n,
        seq: 12,
        contentType: 'PURE_TEXT',
        content,
      });

      const [out] = await svc.attachMediaStatus([input]);

      expect(JSON.parse(out.content)).toEqual({
        text: 'reply',
        quote: { namespaceId: 0, originSeq: 4 },
      });
      expect(input.content).toBe(content);
      expect('id' in out).toBe(false);
    },
  );

  it('every digest has an authz row + READY asset → ready', async () => {
    const store = {
      mediaMessage: {
        findMany: vi.fn().mockResolvedValue([{ messageId: 1n, digest: DIG }]),
      },
      mediaAsset: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ digest: DIG, isDeleted: false }]),
      },
    };
    const svc = new MessageService(
      databaseMock({
        fileSyncProgress: vi.fn().mockResolvedValue([]),
        mediaMessage: store.mediaMessage.findMany,
        mediaAsset: store.mediaAsset.findMany,
      }) as never,
      {} as never,
      {} as never,
    );
    const out = await svc.attachMediaStatus([
      mk({ id: 1n, seq: 5, content: JSON.stringify({ url: url(DIG) }) }),
    ]);
    expect(out[0].mediaStatus).toBe('ready');
  });

  it.each([
    ['pending', 'pending'],
    ['downloading', 'pending'],
    ['ready', 'pending'],
    ['failed', 'pending'],
  ] as const)(
    'ignores temporary %s status for an inbound STUB (%s)',
    async (job, expected) => {
      const svc = new MessageService(
        databaseMock({
          fileSyncProgress: vi.fn().mockResolvedValue([]),
          mediaMessage: vi.fn().mockResolvedValue([]),
          mediaAsset: vi.fn().mockResolvedValue([]),
          pendingMedia: vi
            .fn()
            .mockResolvedValue([{ messageId: 1n, status: job }]),
        }) as never,
        {} as never,
        {} as never,
      );
      const out = await svc.attachMediaStatus([
        mk({
          id: 1n,
          seq: 5,
          localState: 'STUB',
          content: JSON.stringify({ url: url(DIG) }),
        }),
      ]);

      expect(out[0].mediaStatus).toBe(expected);
    },
  );

  it('uses failed task ownership without consulting staging', async () => {
    const db = databaseMock({
      mediaMessage: vi.fn().mockResolvedValue([]),
      mediaAsset: vi.fn().mockResolvedValue([]),
      fileSyncProgress: vi.fn().mockResolvedValue([{ messageId: 1n }]),
    });
    const svc = new MessageService(db as never, {} as never, {} as never);
    const out = await svc.attachMediaStatus(
      [1n, 2n].map((id) =>
        mk({
          id,
          seq: Number(id),
          localState: 'STUB',
          content: JSON.stringify({ url: url(DIG) }),
        }),
      ),
    );
    expect(out.map((row) => row.mediaStatus)).toEqual(['failed', 'pending']);
    expect(db.db.query.pendingMedia.findMany).not.toHaveBeenCalled();
    expect(db.db.query.fileSyncProgress.findMany).toHaveBeenCalledOnce();
  });

  it('maps an inbound FAILED message to failed while retaining its job row', async () => {
    const svc = new MessageService(
      databaseMock({
        fileSyncProgress: vi.fn().mockResolvedValue([]),
        mediaMessage: vi.fn().mockResolvedValue([]),
        mediaAsset: vi.fn().mockResolvedValue([]),
        pendingMedia: vi
          .fn()
          .mockResolvedValue([{ messageId: 1n, status: 'failed' }]),
      }) as never,
      {} as never,
      {} as never,
    );
    const out = await svc.attachMediaStatus([
      mk({
        id: 1n,
        seq: 5,
        localState: 'FAILED',
        content: JSON.stringify({ url: url(DIG) }),
      }),
    ]);

    expect(out[0].mediaStatus).toBe('failed');
  });

  it('a digest with no authz row → failed', async () => {
    const store = {
      mediaMessage: { findMany: vi.fn().mockResolvedValue([]) },
      mediaAsset: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const svc = new MessageService(
      databaseMock({
        fileSyncProgress: vi.fn().mockResolvedValue([]),
        mediaMessage: store.mediaMessage.findMany,
        mediaAsset: store.mediaAsset.findMany,
      }) as never,
      {} as never,
      {} as never,
    );
    const out = await svc.attachMediaStatus([
      mk({ id: 1n, seq: 5, content: JSON.stringify({ url: url(DIG) }) }),
    ]);
    expect(out[0].mediaStatus).toBe('failed');
  });

  it('a READY asset does not depend on a cached reference count', async () => {
    const store = {
      mediaMessage: {
        findMany: vi.fn().mockResolvedValue([{ messageId: 1n, digest: DIG }]),
      },
      mediaAsset: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ digest: DIG, isDeleted: false }]),
      },
    };
    const svc = new MessageService(
      databaseMock({
        fileSyncProgress: vi.fn().mockResolvedValue([]),
        mediaMessage: store.mediaMessage.findMany,
        mediaAsset: store.mediaAsset.findMany,
      }) as never,
      {} as never,
      {} as never,
    );
    const out = await svc.attachMediaStatus([
      mk({ id: 1n, seq: 5, content: JSON.stringify({ url: url(DIG) }) }),
    ]);
    expect(out[0].mediaStatus).toBe('ready');
  });

  it('a reaped (non-live) asset is not exposed as ready', async () => {
    const svc = new MessageService(
      databaseMock({
        fileSyncProgress: vi.fn().mockResolvedValue([]),
        mediaMessage: vi
          .fn()
          .mockResolvedValue([{ messageId: 1n, digest: DIG }]),
        mediaAsset: vi
          .fn()
          .mockResolvedValue([{ digest: DIG, isDeleted: true }]),
      }) as never,
      {} as never,
      {} as never,
    );
    const out = await svc.attachMediaStatus([
      mk({ id: 1n, seq: 5, content: JSON.stringify({ url: url(DIG) }) }),
    ]);
    expect(out[0].mediaStatus).toBe('failed');
  });

  it('a batch is served by ONE mediaMessage + ONE mediaAsset query (no per-row N+1)', async () => {
    const store = {
      mediaMessage: {
        findMany: vi.fn().mockResolvedValue([{ messageId: 1n, digest: DIG }]),
      },
      mediaAsset: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ digest: DIG, isDeleted: false }]),
      },
    };
    const svc = new MessageService(
      databaseMock({
        fileSyncProgress: vi.fn().mockResolvedValue([]),
        mediaMessage: store.mediaMessage.findMany,
        mediaAsset: store.mediaAsset.findMany,
      }) as never,
      {} as never,
      {} as never,
    );
    const out = await svc.attachMediaStatus([
      mk({ id: 1n, seq: 5, content: JSON.stringify({ url: url(DIG) }) }), // ready
      mk({ id: 2n, seq: 6, content: JSON.stringify({ url: url(D2) }) }), // failed (D2 absent)
    ]);
    expect(out[0].mediaStatus).toBe('ready');
    expect(out[1].mediaStatus).toBe('failed');
    expect(store.mediaMessage.findMany).toHaveBeenCalledTimes(1);
    expect(store.mediaAsset.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('MessageService quote previews', () => {
  const replyContent = JSON.stringify({ text: 'reply', quote: { seq: 4 } });

  it('batch-inlines a current target preview without changing stored content', async () => {
    const reply = mk({
      id: 9n,
      seq: 12,
      contentType: 'PURE_TEXT',
      content: replyContent,
    });
    const target = {
      ...mk({
        id: 4n,
        seq: 4,
        contentType: 'PURE_TEXT',
        content: JSON.stringify({ text: 'original' }),
      }),
      account: { name: 'Alice' },
    };
    const store = {
      message: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([reply])
          .mockResolvedValueOnce([target]),
      },
      mediaMessage: { findMany: vi.fn().mockResolvedValue([]) },
      mediaAsset: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const svc = new MessageService(
      databaseMock({
        message: store.message.findMany,
        user: vi.fn().mockResolvedValue([
          {
            account: 'alice',
            publisherNamespaceId: 0,
            profileNamespaceId: 0,
            name: 'Alice',
          },
        ]),
        fileSyncProgress: vi.fn().mockResolvedValue([]),
        mediaMessage: store.mediaMessage.findMany,
        mediaAsset: store.mediaAsset.findMany,
      }) as never,
      {} as never,
      {} as never,
    );

    const [out] = await svc['attachQuotePreviews'](
      await svc['queryMessageRows'](svc['database'].db, 1, {}),
    );

    expect(JSON.parse(out.content)).toEqual({
      text: 'reply',
      quote: {
        seq: 4,
        author: 'Alice',
        body: 'original',
        contentType: 'PURE_TEXT',
      },
    });
    expect(reply.content).toBe(replyContent);
    expect(store.message.findMany).toHaveBeenCalledTimes(2);
  });

  it('does not expose stored quote digest in client previews', async () => {
    const storedContent = JSON.stringify({
      text: 'reply',
      quote: { seq: 4, digest: 'd'.repeat(64) },
    });
    const reply = mk({
      id: 9n,
      seq: 12,
      contentType: 'PURE_TEXT',
      content: storedContent,
    });
    const target = {
      ...mk({
        id: 4n,
        seq: 4,
        contentType: 'PURE_TEXT',
        content: JSON.stringify({ text: 'original' }),
      }),
      account: { name: 'Alice' },
    };
    const svc = new MessageService(
      databaseMock({
        message: vi.fn().mockResolvedValue([target]),
        user: vi.fn().mockResolvedValue([
          {
            account: 'alice',
            publisherNamespaceId: 0,
            profileNamespaceId: 0,
            name: 'Alice',
          },
        ]),
      }) as never,
      {} as never,
      {} as never,
    );

    const [out] = await svc.attachQuotePreviews([reply]);

    expect(JSON.parse(out.content).quote).toEqual({
      seq: 4,
      author: 'Alice',
      body: 'original',
      contentType: 'PURE_TEXT',
    });
    expect(reply.content).toBe(storedContent);
  });

  it('marks the reply target not found when the target is unavailable', async () => {
    const reply = mk({
      id: 9n,
      seq: 12,
      contentType: 'PURE_TEXT',
      content: replyContent,
    });
    const store = {
      message: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([reply])
          .mockResolvedValueOnce([]),
      },
      mediaMessage: { findMany: vi.fn().mockResolvedValue([]) },
      mediaAsset: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const svc = new MessageService(
      databaseMock({
        message: store.message.findMany,
        user: vi.fn().mockResolvedValue([
          {
            account: 'alice',
            publisherNamespaceId: 0,
            profileNamespaceId: 0,
            name: 'Alice',
          },
        ]),
        fileSyncProgress: vi.fn().mockResolvedValue([]),
        mediaMessage: store.mediaMessage.findMany,
        mediaAsset: store.mediaAsset.findMany,
      }) as never,
      {} as never,
      {} as never,
    );

    const [out] = await svc['attachQuotePreviews'](
      await svc['queryMessageRows'](svc['database'].db, 1, {}),
    );

    expect(JSON.parse(out.content)).toEqual({
      text: 'reply',
      quote: { seq: 4, status: 'NOT_FOUND' },
    });
  });

  it('combines the shared image summary with independent reply visual metadata', async () => {
    const reply = mk({
      id: 9n,
      seq: 12,
      contentType: 'PURE_TEXT',
      content: replyContent,
    });
    const target = {
      ...mk({
        id: 4n,
        seq: 4,
        contentType: 'IMAGE',
        content: JSON.stringify({
          url: '/uploads/cas/aa/bb/asset.jpg',
          size: 2048,
        }),
      }),
      account: { name: 'Alice' },
    };
    const svc = new MessageService(
      databaseMock({
        message: vi.fn().mockResolvedValue([target]),
        user: vi.fn().mockResolvedValue([
          {
            account: 'alice',
            publisherNamespaceId: 0,
            profileNamespaceId: 0,
            name: 'Alice',
          },
        ]),
      }) as never,
      {} as never,
      {} as never,
    );

    const [out] = await svc.attachQuotePreviews([reply]);

    expect(JSON.parse(out.content).quote).toEqual({
      seq: 4,
      author: 'Alice',
      body: '[Photo]',
      contentType: 'IMAGE',
      image: '/uploads/cas/aa/bb/asset.jpg',
      imageSize: 2048,
      imageShape: 'thumbnail',
    });
  });

  it('uses a link card title and thumbnail in a reply preview', async () => {
    const reply = mk({
      id: 9n,
      seq: 12,
      contentType: 'PURE_TEXT',
      content: replyContent,
    });
    const target = {
      ...mk({
        id: 4n,
        seq: 4,
        contentType: 'LINK',
        content: JSON.stringify({
          url: 'https://example.com/article',
          title: '',
          description: 'Example article description',
          image: 'data:image/webp;base64,preview',
        }),
      }),
      account: { name: 'Alice' },
    };
    const svc = new MessageService(
      databaseMock({
        message: vi.fn().mockResolvedValue([target]),
        user: vi.fn().mockResolvedValue([
          {
            account: 'alice',
            publisherNamespaceId: 0,
            profileNamespaceId: 0,
            name: 'Alice',
          },
        ]),
      }) as never,
      {} as never,
      {} as never,
    );

    const [out] = await svc.attachQuotePreviews([reply]);

    expect(JSON.parse(out.content).quote).toEqual({
      seq: 4,
      author: 'Alice',
      body: 'Example article description',
      contentType: 'LINK',
      image: 'data:image/webp;base64,preview',
      imageShape: 'thumbnail',
    });
  });

  it('uses contact card identity and avatar in a reply preview', async () => {
    const reply = mk({
      id: 9n,
      seq: 12,
      contentType: 'PURE_TEXT',
      content: replyContent,
    });
    const target = {
      ...mk({
        id: 4n,
        seq: 4,
        contentType: 'CONTACT_CARD',
        creatorAccount: 'bob',
        content: JSON.stringify({
          account: 'alice',
          domain: 'remote.example',
          publicKey: 'p'.repeat(43) + '=',
          displayName: 'Alice',
          avatar: '/uploads/cas/aa/bb/avatar.webp',
        }),
      }),
      account: { name: 'Bob' },
    };
    const svc = new MessageService(
      databaseMock({
        message: vi.fn().mockResolvedValue([target]),
        user: vi.fn().mockResolvedValue([
          {
            account: 'bob',
            publisherNamespaceId: 0,
            profileNamespaceId: 0,
            name: 'Bob',
          },
        ]),
      }) as never,
      {} as never,
      {} as never,
    );

    const [out] = await svc.attachQuotePreviews([reply]);

    expect(JSON.parse(out.content).quote).toEqual({
      seq: 4,
      author: 'Bob',
      body: '[Contact] Alice',
      contentType: 'CONTACT_CARD',
      image: '/uploads/cas/aa/bb/avatar.webp',
      imageLabel: 'Alice',
      imageIdentity: 'alice',
      imageShape: 'avatar',
    });
  });
});
