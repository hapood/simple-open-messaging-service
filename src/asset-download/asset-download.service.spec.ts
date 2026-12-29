import { describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { AssetDownloadService } from './asset-download.service.js';
import { assetDownload } from '../database/schema.js';

type RowStatus = 'PENDING' | 'DOWNLOADING' | 'STAGED' | 'LANDED' | 'FAILED';

type Row = {
  id: bigint;
  requestKey: string;
  kind: string;
  sourceUrl: string;
  digest: string | null;
  tmpKey: string;
  bytes: bigint | null;
  status: RowStatus;
  errorReason: string | null;
  updatedAt: Date;
  completedAt: Date | null;
};

const STALE_MS = 2 * 60 * 1000;

/**
 * In-memory DatabaseService stand-in. Update predicates are evaluated by translating the
 * service's drizzle conditions through PgDialect (the repo's established spec pattern) and
 * matching the four SQL shapes the service emits: the restart sweep, the claim takeover,
 * per-id transitions/completions and the digest/status markLanded filter.
 */
function databaseMock(seed: Partial<Row>[] = []) {
  const rows: Row[] = seed.map((row, index) => ({
    id: BigInt(index + 1),
    requestKey: row.requestKey!,
    kind: row.kind ?? 'link-image',
    sourceUrl: row.sourceUrl ?? 'https://x.example/i',
    digest: row.digest ?? null,
    tmpKey:
      row.tmpKey ??
      `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    bytes: row.bytes ?? null,
    status: row.status ?? 'PENDING',
    errorReason: row.errorReason ?? null,
    updatedAt: row.updatedAt ?? new Date(),
    completedAt: null,
  }));
  let nextId = BigInt(rows.length + 1);

  const dialect = new PgDialect();
  const translate = (predicate: unknown) =>
    dialect.sqlToQuery(predicate as never);
  const matches = (row: Row, sql: string, params: unknown[]): boolean => {
    if (sql.startsWith('"AssetDownload"."status" in')) {
      // Restart sweep: inArray binds the status list as flat params.
      return (params as RowStatus[]).includes(row.status);
    }
    if (sql.startsWith('("AssetDownload"."requestKey" = $1 and')) {
      // Claim takeover: FAILED rows, or un-settled claims stale enough to belong to
      // a dead process. Settled rows (STAGED/LANDED) never go stale.
      const staleUnsettled =
        (row.status === 'PENDING' || row.status === 'DOWNLOADING') &&
        row.updatedAt.getTime() < new Date(params[1] as string).getTime();
      return (
        row.requestKey === params[0] &&
        (row.status === 'FAILED' || staleUnsettled)
      );
    }
    if (sql.startsWith('"AssetDownload"."id" = $1')) {
      return row.id === params[0];
    }
    if (sql.startsWith('("AssetDownload"."digest" = $1 and')) {
      return row.digest === params[0] && row.status === params[1];
    }
    throw new Error(`unrecognized predicate: ${sql}`);
  };

  const db = {
    insert: (table: unknown) => {
      expect(table).toBe(assetDownload);
      return {
        values: (value: Record<string, unknown>) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              if (rows.some((row) => row.requestKey === value.requestKey)) {
                return [];
              }
              const row: Row = {
                id: nextId++,
                requestKey: value.requestKey as string,
                kind: value.kind as string,
                sourceUrl: value.sourceUrl as string,
                digest: null,
                tmpKey: `00000000-0000-4000-8000-${String(nextId).padStart(12, '0')}`,
                bytes: null,
                status: 'PENDING',
                errorReason: null,
                updatedAt: new Date(),
                completedAt: null,
              };
              rows.push(row);
              return [{ ...row }];
            },
          }),
        }),
      };
    },
    update: (table: unknown) => {
      expect(table).toBe(assetDownload);
      return {
        set: (setValues: Record<string, unknown>) => {
          const applyWith = async (sql: string, params: unknown[]) => {
            const taken = rows.filter((row) => matches(row, sql, params));
            for (const row of taken) {
              Object.assign(row, {
                status: setValues.status ?? row.status,
                errorReason:
                  'errorReason' in setValues
                    ? setValues.errorReason
                    : row.errorReason,
                digest: setValues.digest ?? row.digest,
                tmpKey: setValues.tmpKey ?? row.tmpKey,
                bytes: setValues.bytes ?? row.bytes,
                completedAt: setValues.completedAt ?? row.completedAt,
                updatedAt: new Date(),
              });
            }
            return taken.map((row) => ({ ...row }));
          };
          // Drizzle update builders are both awaitable and chainable into
          // .returning(); mirror that duality for the two call shapes the
          // service uses (transitions are awaited, the claim chains .returning).
          const makeResult = (predicate: unknown) => ({
            returning: async () => {
              const { sql, params } = translate(predicate);
              return applyWith(sql, params);
            },
            then: (
              onFulfilled: (value: unknown) => unknown,
              onRejected: (reason: unknown) => unknown,
            ) => {
              const { sql, params } = translate(predicate);
              return applyWith(sql, params).then(onFulfilled, onRejected);
            },
          });
          return {
            where: (predicate: unknown) => makeResult(predicate),
          };
        },
      };
    },
    query: {
      assetDownload: {
        findFirst: async ({ where }: { where: unknown }) => {
          const { sql, params } = translate(where);
          if (!sql.startsWith('"AssetDownload"."requestKey" = $1')) {
            throw new Error(`unrecognized lookup: ${sql}`);
          }
          const row = rows.find((row) => row.requestKey === params[0]);
          return row ? { ...row } : undefined;
        },
      },
    },
  };
  return { db, rows };
}

function serviceWith(db: ReturnType<typeof databaseMock>) {
  return {
    service: new AssetDownloadService({ db: db.db } as never),
    rows: db.rows,
  };
}

const ARTIFACT = { digest: 'a'.repeat(64), tmpKey: 'k1', bytes: 3 };

describe('AssetDownloadService', () => {
  it('restart sweep demotes PENDING, DOWNLOADING and STAGED; LANDED survives', async () => {
    const { service, rows } = serviceWith(
      databaseMock([
        { requestKey: 'a', status: 'PENDING' },
        { requestKey: 'b', status: 'DOWNLOADING' },
        { requestKey: 'c', status: 'STAGED', digest: 'a'.repeat(64) },
        { requestKey: 'd', status: 'LANDED', digest: 'a'.repeat(64) },
      ]),
    );
    await service.onModuleInit();
    const byKey = new Map(rows.map((row) => [row.requestKey, row.status]));
    expect(byKey.get('a')).toBe('FAILED');
    expect(byKey.get('b')).toBe('FAILED');
    expect(byKey.get('c')).toBe('FAILED');
    expect(byKey.get('d')).toBe('LANDED');
  });

  it('coalesces concurrent runs of one request key into a single task', async () => {
    const { service, rows } = serviceWith(databaseMock());
    let runs = 0;
    const task = async () => {
      runs++;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { ...ARTIFACT };
    };
    const [first, second] = await Promise.all([
      service.run('a', 'link-image', 'https://x.example/i', task),
      service.run('a', 'link-image', 'https://x.example/i', task),
    ]);
    expect(runs).toBe(1);
    expect(first).toEqual(second);
    expect(rows[0].status).toBe('STAGED');
    expect(rows[0].digest).toBe(ARTIFACT.digest);
  });

  it('reuses a settled row without invoking the task', async () => {
    const { service } = serviceWith(databaseMock());
    const first = await service.run(
      'a',
      'link-image',
      'https://x.example/i',
      async () => ({ ...ARTIFACT }),
    );
    const task = vi.fn(async () => ({ digest: 'b'.repeat(64) }));
    const second = await service.run(
      'a',
      'link-image',
      'https://x.example/i',
      task,
    );
    expect(task).not.toHaveBeenCalled();
    expect(second).toEqual(first);
  });

  it('records FAILED and rethrows so the next claim restarts', async () => {
    const { service, rows } = serviceWith(databaseMock());
    await expect(
      service.run('a', 'link-image', 'https://x.example/i', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(rows[0].status).toBe('FAILED');
    expect(rows[0].errorReason).toBe('boom');
    const retried = await service.run(
      'a',
      'link-image',
      'https://x.example/i',
      async () => ({ digest: 'a'.repeat(64), tmpKey: 'k2', bytes: 3 }),
    );
    expect(retried.digest).toBe('a'.repeat(64));
    expect(rows[0].status).toBe('STAGED');
  });

  it('takes over a stale claim but never a settled row', async () => {
    const stale = new Date(Date.now() - STALE_MS - 1000);
    const { service, rows } = serviceWith(
      databaseMock([
        { requestKey: 'dead', status: 'DOWNLOADING', updatedAt: stale },
        {
          requestKey: 'live',
          status: 'STAGED',
          digest: 'a'.repeat(64),
          updatedAt: stale,
        },
      ]),
    );
    // The stale DOWNLOADING claim is revived and re-run.
    await service.run(
      'dead',
      'link-image',
      'https://x.example/dead',
      async () => ({
        ...ARTIFACT,
      }),
    );
    expect(rows.find((row) => row.requestKey === 'dead')?.status).toBe(
      'STAGED',
    );
    // The settled row is old but never stale: the task is not invoked.
    const task = vi.fn(async () => ({ digest: 'b'.repeat(64) }));
    await service.run('live', 'link-image', 'https://x.example/live', task);
    expect(task).not.toHaveBeenCalled();
  });

  it('marks STAGED rows LANDED by digest, idempotently', async () => {
    const { service, rows } = serviceWith(databaseMock());
    await service.run('a', 'link-image', 'https://x.example/i', async () => ({
      ...ARTIFACT,
    }));
    await service.markLanded(ARTIFACT.digest);
    expect(rows[0].status).toBe('LANDED');
    await service.markLanded(ARTIFACT.digest);
    expect(rows[0].status).toBe('LANDED');
  });

  it('limits per-host concurrency', async () => {
    const { service } = serviceWith(databaseMock());
    let inFlight = 0;
    let peak = 0;
    const task = async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight--;
      return { digest: null };
    };
    await Promise.all(
      ['a', 'b', 'c'].map((key) =>
        service.run(key, 'link-page', `https://x.example/${key}`, task),
      ),
    );
    // PER_HOST_LIMIT is 2: three same-host downloads never all run at once.
    expect(peak).toBe(2);
  });

  it('exposes progress for an in-flight download only after it reports bytes', async () => {
    const { service } = serviceWith(databaseMock());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = service.run(
      'a',
      'link-image',
      'https://x.example/i',
      async (report: (received: number, total: number | null) => void) => {
        report(5, 10);
        await gate;
        return { ...ARTIFACT };
      },
    );
    expect(service.progress('b')).toBeUndefined();
    await vi.waitFor(() => {
      expect(service.progress('a')).toMatchObject({ received: 5, total: 10 });
    });
    release();
    await run;
    expect(service.progress('a')).toBeUndefined();
  });
});
