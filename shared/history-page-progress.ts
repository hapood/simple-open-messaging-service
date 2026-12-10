/** Validate directional protocol evidence without inspecting visible items. */
export interface HistoryIntervalCoordinates {
  left: number;
  right: number;
}

export function historyPageProgress(params: {
  direction: 'older' | 'newer';
  cursor: number;
  through: number;
  scannedThrough: number;
  hasMore: boolean;
  lower: number;
  upper: number;
}): {
  /** Coordinates this response classifies. */
  scan: HistoryIntervalCoordinates;
  /** Coordinates the server reports having scanned. Every item lies inside. */
  reported: HistoryIntervalCoordinates;
  /** Whether the direction still has coordinates outside this request. */
  hasMore: boolean;
} {
  const { direction, cursor, through, scannedThrough, hasMore, lower, upper } =
    params;
  const older = direction === 'older';
  if (
    !Number.isSafeInteger(cursor) ||
    !Number.isSafeInteger(through) ||
    !Number.isSafeInteger(scannedThrough) ||
    typeof hasMore !== 'boolean'
  )
    throw new Error('invalid history progress');
  if (older ? through >= cursor : through <= cursor)
    throw new Error('history request is empty');
  if (older ? scannedThrough < through || scannedThrough > cursor
    : scannedThrough > through || scannedThrough < cursor)
    throw new Error('history scan escaped request bounds');
  if (hasMore && scannedThrough === cursor)
    throw new Error('history page made no progress');
  const interval = (end: number): HistoryIntervalCoordinates => older
    ? { left: end - 1, right: cursor - 1 }
    : { left: cursor, right: end };
  // Completion confirms the requested extent, including empty coordinates the
  // server clipped from its scan. A partial page confirms only its scan cursor.
  // Neither derives extent from item endpoints.
  return {
    scan: interval(hasMore ? scannedThrough : through),
    reported: interval(scannedThrough),
    hasMore: hasMore || (older ? through > lower + 1 : through < upper),
  };
}
