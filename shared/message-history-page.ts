/** History intervals use (left, right]. Zero is an initial cursor, not a message. */
export type MessageHistoryItem<M> =
  | { kind: 'message'; message: M }
  | { kind: 'gap'; left: number; right: number; recoverable: boolean };

/** Items are chronological; scan evidence is independent of visible rows. */
export interface MessageHistoryPage<M> {
  items: MessageHistoryItem<M>[];
  scannedThrough: number;
  hasMore: boolean;
  resolvedAnchorSeq: number | null;
}

export interface MessageHistoryScan {
  left: number;
  right: number;
}

/** Build a bounded chronological page without deriving scan extent from items. */
export function projectMessageHistoryItems<M extends { seq: number }>(
  scan: MessageHistoryScan,
  messages: readonly M[],
  gaps: readonly { left: number; right: number; recoverable: boolean }[],
): MessageHistoryItem<M>[] {
  if (!Number.isSafeInteger(scan.left) || !Number.isSafeInteger(scan.right) ||
      scan.left < 0 || scan.right < scan.left)
    throw new Error('invalid history scan');
  const clipped = gaps.flatMap((gap) => {
    if (!Number.isSafeInteger(gap.left) || !Number.isSafeInteger(gap.right) ||
        gap.left < 0 || gap.left >= gap.right || typeof gap.recoverable !== 'boolean')
      throw new Error('invalid history gap');
    const left = Math.max(scan.left, gap.left);
    const right = Math.min(scan.right, gap.right);
    return left < right ? [{ kind: 'gap' as const, left, right, recoverable: gap.recoverable }] : [];
  }).sort((a, b) => a.left - b.left);
  const normalized: typeof clipped = [];
  for (const gap of clipped) {
    const last = normalized.at(-1);
    if (last && gap.left < last.right) throw new Error('overlapping history gaps');
    if (last && gap.left === last.right && gap.recoverable === last.recoverable)
      last.right = gap.right;
    else normalized.push(gap);
  }
  const seen = new Set<number>();
  const items: MessageHistoryItem<M>[] = messages.map((message) => {
    if (!Number.isSafeInteger(message.seq) || message.seq <= scan.left || message.seq > scan.right)
      throw new Error('message outside history scan');
    if (seen.has(message.seq)) throw new Error('duplicate history coordinate');
    seen.add(message.seq);
    if (normalized.some((gap) => gap.left < message.seq && message.seq <= gap.right))
      throw new Error('message overlaps history gap');
    return { kind: 'message', message };
  });
  items.push(...normalized);
  const coordinate = (item: MessageHistoryItem<M>) => item.kind === 'message' ? item.message.seq : item.right;
  return items.sort((a, b) => coordinate(a) - coordinate(b));
}
