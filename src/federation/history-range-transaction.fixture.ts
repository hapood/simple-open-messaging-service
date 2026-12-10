import { vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { federationThreadHistoryRange } from '../database/schema.js';

type Row = typeof federationThreadHistoryRange.$inferSelect;
type Input = Pick<Row, 'leftExclusive' | 'rightInclusive' | 'messageSeqOffset' | 'state'>;

/** In-memory transaction fixture exercising the production range reducer. */
export function historyRangeTransaction(initial: Input[], curSeq = 200) {
  let rows = initial.map((row, index) => ({
    ...row, id: BigInt(index + 1), threadId: 31, namespaceId: 3,
    createdAt: new Date(0), updatedAt: new Date(0),
  }));
  let nextId = BigInt(rows.length + 1);
  const execute = vi.fn().mockResolvedValue({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ authorizationEpoch: 7, curSeq }] });
  const orderBy = vi.fn(async () => rows.map((row) => ({ ...row }))
    .sort((a, b) => a.leftExclusive - b.leftExclusive));
  const select = vi.fn(() => ({ from: () => ({ where: () => ({ orderBy }) }) }));
  const values = vi.fn(async (input: Input | Input[]) => {
    for (const row of Array.isArray(input) ? input : [input]) {
      rows.push({ ...row, id: nextId++, threadId: 31, namespaceId: 3,
        createdAt: new Date(0), updatedAt: new Date(0) });
    }
  });
  const insert = vi.fn(() => ({ values }));
  const remove = vi.fn(() => ({ where: async (condition: Parameters<PgDialect['sqlToQuery']>[0]) => {
    const query = new PgDialect().sqlToQuery(condition);
    const offset = query.params.at(-1);
    rows = rows.filter((row) => row.messageSeqOffset !== offset);
  } }));
  const set = vi.fn(() => ({ where: vi.fn().mockResolvedValue(undefined) }));
  const update = vi.fn(() => ({ set }));
  return { tx: { execute, select, insert, delete: remove, update }, execute, values,
    ranges: () => rows.map(({ leftExclusive, rightInclusive, messageSeqOffset, state }) => ({
      leftExclusive, rightInclusive, messageSeqOffset, state,
    })).sort((a, b) => a.leftExclusive - b.leftExclusive) };
}
