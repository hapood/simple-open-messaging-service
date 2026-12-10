/** All history coordinates are (left, right]; zero is a cursor, not a message. */
export interface HistoryRange {
  left: number;
  right: number;
  state: 'COVERED' | 'PENDING' | 'UNAVAILABLE';
}

export interface HistoryScan {
  left: number;
  right: number;
}

function assertInterval(range: HistoryScan): void {
  if (!Number.isSafeInteger(range.left) || !Number.isSafeInteger(range.right) ||
      range.left < 0 || range.right <= range.left) {
    throw new Error('history interval requires 0 <= left < right');
  }
}

function contains(range: HistoryScan, left: number, right: number): boolean {
  return range.left <= left && right <= range.right;
}

/** Initialize or extend a continuous classification from cursor zero. */
export function extendHistoryRanges(
  current: readonly HistoryRange[],
  knownEnd: number,
): HistoryRange[] {
  if (!Number.isSafeInteger(knownEnd) || knownEnd < 0)
    throw new Error('history end must be a nonnegative integer');
  const result: HistoryRange[] = [];
  let cursor = 0;
  for (const range of current) {
    assertInterval(range);
    if (range.left !== cursor)
      throw new Error('history ranges must be continuous from zero');
    if (!['COVERED', 'PENDING', 'UNAVAILABLE'].includes(range.state))
      throw new Error('invalid history range state');
    const previous = result.at(-1);
    if (previous && previous.state === range.state)
      throw new Error('history ranges are not canonical');
    result.push({ ...range });
    cursor = range.right;
  }
  if (knownEnd > cursor) {
    const last = result.at(-1);
    if (last?.state === 'PENDING') last.right = knownEnd;
    else result.push({ left: cursor, right: knownEnd, state: 'PENDING' });
  }
  return result;
}

/**
 * Apply one confirmed scan without deriving coverage from message presence.
 * Full intersecting gap facts are accepted but can only change the actual scan.
 * Coordinates must belong to one timeline and one fixed sequence translation.
 */
export function reduceHistoryRanges(
  current: readonly HistoryRange[],
  scan: HistoryScan,
  gaps: readonly HistoryRange[],
): HistoryRange[] {
  assertInterval(scan);
  let previous: HistoryRange | undefined;
  for (const range of current) {
    assertInterval(range);
    if (!['COVERED', 'PENDING', 'UNAVAILABLE'].includes(range.state))
      throw new Error('invalid history range state');
    if (previous && (range.left < previous.right ||
        (range.left === previous.right && range.state === previous.state)))
      throw new Error('history ranges are not canonical');
    previous = range;
  }
  previous = undefined;
  for (const gap of gaps) {
    assertInterval(gap);
    if (gap.state !== 'PENDING' && gap.state !== 'UNAVAILABLE')
      throw new Error('a history gap must be pending or unavailable');
    if (gap.left >= scan.right || gap.right <= scan.left)
      throw new Error('history gap does not intersect scan');
    if (previous && gap.left < previous.right)
      throw new Error('history gaps overlap or are not sorted');
    previous = gap;
  }
  const boundaries = new Set([scan.left, scan.right]);
  for (const range of [...current, ...gaps]) {
    boundaries.add(range.left);
    boundaries.add(range.right);
  }
  const sorted = [...boundaries].sort((a, b) => a - b);
  const result: HistoryRange[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const left = sorted[i]!;
    const right = sorted[i + 1]!;
    let state = current.find((range) => contains(range, left, right))?.state;
    if (contains(scan, left, right)) {
      const incoming = gaps.find((gap) => contains(gap, left, right))?.state ?? 'COVERED';
      if (incoming === 'COVERED' || state === undefined ||
          (incoming === 'UNAVAILABLE' && state !== 'COVERED')) state = incoming;
    }
    if (state === undefined) continue;
    const last = result.at(-1);
    if (last && last.right === left && last.state === state) last.right = right;
    else result.push({ left, right, state });
  }
  return result;
}
