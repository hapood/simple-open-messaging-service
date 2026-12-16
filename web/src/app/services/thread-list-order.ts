import type { ConversationItem } from './model';

/** Synchronization versions never determine display order. */
export function compareThreadItems(
  left: ConversationItem,
  right: ConversationItem,
): number {
  const leftVisible = left.visible;
  const rightVisible = right.visible;
  if (leftVisible !== rightVisible) return leftVisible ? -1 : 1;
  if (!leftVisible) return 0;
  return (
    Number(right.pinned) - Number(left.pinned) ||
    (left.pinned
      ? (right.pinnedAt ?? 0) - (left.pinnedAt ?? 0)
      : right.threadOrderId - left.threadOrderId) ||
    right.threadId - left.threadId
  );
}

/** Preserve unchanged positions; insert only additions and changed ordering keys.
 * A preference-only feed update must never prepend an ordinary conversation. */
export function mergeThreadItems(
  items: ConversationItem[],
  updates: ConversationItem[],
): ConversationItem[] {
  const pending = new Map(updates.map((item) => [item.threadId, item]));
  const retained: ConversationItem[] = [];
  for (const item of items) {
    const replacement = pending.get(item.threadId);
    if (!replacement) retained.push(item);
    else if (compareThreadItems(item, replacement) === 0) {
      retained.push(replacement);
      pending.delete(item.threadId);
    }
  }
  for (const item of pending.values()) {
    if (item.visible &&
        (!Number.isSafeInteger(item.threadOrderId) || item.threadOrderId < 1))
      throw new Error(`Visible thread ${item.threadId} has no threadOrderId`);
    let low = 0;
    let high = retained.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (compareThreadItems(retained[middle], item) <= 0) low = middle + 1;
      else high = middle;
    }
    retained.splice(low, 0, item);
  }
  return retained;
}
