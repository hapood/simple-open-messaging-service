export interface ServerGapRange {
  /** Exclusive boundary; zero is the initial cursor, not a message. */
  left: number;
  /** Inclusive boundary. */
  right: number;
  state: 'SERVER_PENDING' | 'SERVER_UNAVAILABLE';
}

/**
 * Split a (left, right] gap around an inclusive read position.
 * The older segment includes readSeq; the newer segment starts at readSeq + 1.
 * Persisted storage retains the original unsplit gap.
 */
export function splitServerGapByReadSeq<T extends ServerGapRange>(
  gap: T,
  readSeq: number | null | undefined,
): T[] {
  if (
    readSeq == null ||
    !Number.isSafeInteger(readSeq) ||
    readSeq <= gap.left ||
    readSeq >= gap.right
  ) return [gap];
  return [
    { ...gap, right: readSeq },
    { ...gap, left: readSeq },
  ];
}

/** Clip a gap to the protocol-confirmed scan; both use (left, right]. */
export function clipServerGapToScanRange<T extends ServerGapRange>(
  gap: T,
  scanLeft: number | null | undefined,
  scanRight: number | null | undefined,
): T | null {
  const left = scanLeft == null ? gap.left : Math.max(gap.left, scanLeft);
  const right = scanRight == null ? gap.right : Math.min(gap.right, scanRight);
  if (left >= right) return null;
  if (left === gap.left && right === gap.right) return gap;
  return { ...gap, left, right };
}
