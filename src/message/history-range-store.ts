import { and, asc, eq } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { federationThreadHistoryRange } from '../database/schema.js';
import { reduceHistoryRanges, type HistoryRange, type HistoryScan } from './history-range.js';

/**
 * Callers serialize changes with the owning thread content lock and validate
 * the captured authorization epoch before invoking this operation. The scope
 * must already have reserved a fixed publisher-to-local coordinate translation.
 */
export async function applyHistoryRangeScanInTx(
  tx: DatabaseTransaction,
  scope: { threadId: number; namespaceId: number; messageSeqOffset: number },
  scan: HistoryScan,
  gaps: readonly HistoryRange[],
): Promise<HistoryRange[]> {
  const owner = and(
    eq(federationThreadHistoryRange.threadId, scope.threadId),
    eq(federationThreadHistoryRange.namespaceId, scope.namespaceId),
  );
  const rows = await tx.select().from(federationThreadHistoryRange)
    .where(owner).orderBy(asc(federationThreadHistoryRange.leftExclusive));
  // Never merge across translations or silently rewrite already reserved slots.
  if (rows.some((row) => row.messageSeqOffset !== scope.messageSeqOffset &&
      row.leftExclusive < scan.right && scan.left < row.rightInclusive)) {
    throw new Error('history scan crosses a publisher coordinate translation');
  }
  const current = rows.filter((row) => row.messageSeqOffset === scope.messageSeqOffset);
  const canonical: HistoryRange[] = [];
  for (const row of current) {
    const previous = canonical.at(-1);
    if (previous && previous.right === row.leftExclusive && previous.state === row.state)
      previous.right = row.rightInclusive;
    else canonical.push({ left: row.leftExclusive, right: row.rightInclusive, state: row.state });
  }
  const ranges = reduceHistoryRanges(canonical, scan, gaps);
  await tx.delete(federationThreadHistoryRange).where(and(owner,
    eq(federationThreadHistoryRange.messageSeqOffset, scope.messageSeqOffset)));
  if (ranges.length) {
    await tx.insert(federationThreadHistoryRange).values(ranges.map((range) => ({
      ...scope, leftExclusive: range.left, rightInclusive: range.right, state: range.state,
    })));
  }
  return ranges;
}
