import type { GapPageRequest, GapPageResult, GapSource } from '../../lib/chat-box/cb-source';
import { PAGE_SIZE } from '../../lib/chat-box/chatbox-entry.contract';
import type { WindowItem } from '../../lib/chat-box/cb-source';
import type { GapEntry } from '../../lib/chat-box/chatbox-entry.contract';

/** Mounted Gap orchestration: at most two nonoverlapping bounded pages. */
export async function requestGap(
  source: GapSource,
  gap: GapEntry['data'],
  signal: AbortSignal,
): Promise<readonly WindowItem[]> {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(gap.left) || !Number.isSafeInteger(gap.right) || gap.left < 0 || gap.right <= gap.left)
    throw new Error('Invalid gap interval');
  const newerRequest: GapPageRequest = { left: gap.left, right: gap.right, direction: 'newer', count: PAGE_SIZE };
  const newer = await source.requestGapPage(newerRequest, signal);
  signal.throwIfAborted();
  const remainingLeft = validatePage(newerRequest, newer);
  if (remainingLeft === gap.right) return newer.items;
  const olderRequest: GapPageRequest = { left: remainingLeft, right: gap.right, direction: 'older', count: PAGE_SIZE };
  const older = await source.requestGapPage(olderRequest, signal);
  signal.throwIfAborted();
  const remainingRight = validatePage(olderRequest, older);
  const items: WindowItem[] = [...newer.items];
  if (remainingLeft < remainingRight)
    items.push({ ...gap, left: remainingLeft, right: remainingRight });
  items.push(...older.items);
  return items;
}

function validatePage(request: GapPageRequest, result: GapPageResult): number {
  const scanned = result.scannedThrough;
  if (!Number.isSafeInteger(scanned) || scanned < request.left || scanned > request.right)
    throw new Error('Gap page returned invalid scan coverage');
  const boundary = result.hasMore ? scanned : request.direction === 'newer' ? request.right : request.left;
  const left = request.direction === 'newer' ? request.left : boundary;
  const right = request.direction === 'newer' ? boundary : request.right;
  let previous = left;
  for (const item of result.items) {
    const itemLeft = 'seq' in item ? item.seq - 1 : item.left;
    const itemRight = 'seq' in item ? item.seq : item.right;
    if (itemLeft < previous || itemRight <= itemLeft || itemRight > right)
      throw new Error('Gap page items must be chronological and inside reported coverage');
    previous = itemRight;
  }
  return boundary;
}
