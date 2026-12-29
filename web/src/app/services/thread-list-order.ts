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

function validateThreadOrderItem(item: ConversationItem): void {
  if (
    item.visible &&
    (!Number.isSafeInteger(item.threadOrderId) || item.threadOrderId < 1)
  ) {
    throw new Error(`Visible thread ${item.threadId} has no threadOrderId`);
  }
}

function isCanonicalOrder(items: readonly ConversationItem[]): boolean {
  for (let i = 1; i < items.length; i++) {
    if (compareThreadItems(items[i - 1], items[i]) >= 0) return false;
  }
  return true;
}

function lowerBound(
  items: readonly ConversationItem[],
  target: ConversationItem,
): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compareThreadItems(items[middle], target) < 0) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Indexed ordered projection (`list` + `threadId -> index` map) for conversations.
 *
 * - Lookups by `threadId` are `O(1)` via the index map.
 * - Updates whose ordering key (`visible`, `pinned`, `pinnedAt`, `threadOrderId`) is
 *   unchanged locate the exact slot in `O(1)` and replace in place without scanning.
 * - Repositioned items check their current neighbors in `O(1)`, binary-search the target
 *   slot in `O(log N)`, and shift only the contiguous `[from, to]` segment instead of
 *   rebuilding the unaffected prefix/suffix.
 */
export class ThreadOrderIndex {
  private list: ConversationItem[] = [];
  private readonly indexById = new Map<number, number>();

  get items(): ConversationItem[] {
    return this.list;
  }

  get size(): number {
    return this.list.length;
  }

  clear(): void {
    this.list = [];
    this.indexById.clear();
  }

  get(threadId: number): ConversationItem | undefined {
    const index = this.indexById.get(threadId);
    return index === undefined ? undefined : this.list[index];
  }

  indexOf(threadId: number): number | undefined {
    return this.indexById.get(threadId);
  }

  has(threadId: number): boolean {
    return this.indexById.has(threadId);
  }

  /** Adopt pre-sorted items in O(N), falling back to a sort only when out of order. */
  reset(items: readonly ConversationItem[]): ConversationItem[] {
    const seen = new Set<number>();
    const deduped: ConversationItem[] = [];
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (seen.has(item.threadId)) continue;
      validateThreadOrderItem(item);
      seen.add(item.threadId);
      deduped.push(item);
    }
    deduped.reverse();
    if (!isCanonicalOrder(deduped)) {
      deduped.sort(compareThreadItems);
    }
    this.list = deduped;
    this.indexById.clear();
    for (let i = 0; i < deduped.length; i++) {
      this.indexById.set(deduped[i].threadId, i);
    }
    return this.list;
  }

  /** Map every existing item without changing ordering keys; re-indexes only if order shifts. */
  mapInPlace(
    transform: (item: ConversationItem) => ConversationItem,
  ): ConversationItem[] {
    if (this.list.length === 0) return this.list;
    let changed = false;
    let orderChanged = false;
    const next = new Array<ConversationItem>(this.list.length);
    for (let i = 0; i < this.list.length; i++) {
      const current = this.list[i];
      const updated = transform(current);
      if (updated !== current) {
        changed = true;
        if (compareThreadItems(current, updated) !== 0) orderChanged = true;
      }
      next[i] = updated;
    }
    if (!changed) return this.list;
    if (orderChanged) return this.reset(next);
    this.list = next;
    return this.list;
  }

  /** Apply a committed update batch using O(1) index lookup and localized range shifts. */
  applyUpdates(updates: readonly ConversationItem[]): ConversationItem[] {
    if (updates.length === 0) return this.list;

    // Coalesce duplicate threadIds within the same batch so the final row wins.
    const pending = new Map<number, ConversationItem>();
    for (const item of updates) {
      validateThreadOrderItem(item);
      pending.set(item.threadId, item);
    }

    if (this.list.length === 0) {
      const next = [...pending.values()].sort(compareThreadItems);
      this.list = next;
      this.indexById.clear();
      for (let i = 0; i < next.length; i++) {
        this.indexById.set(next[i].threadId, i);
      }
      return this.list;
    }

    let cloned = false;
    const ensureMutable = (): ConversationItem[] => {
      if (!cloned) {
        this.list = this.list.slice();
        cloned = true;
      }
      return this.list;
    };

    for (const item of pending.values()) {
      const existingIndex = this.indexById.get(item.threadId);
      if (existingIndex !== undefined) {
        const current = this.list[existingIndex];
        if (current === item) continue;
        const arr = ensureMutable();
        // Fast O(1) path: ordering key unchanged (e.g. unread/preview/mute/alias update).
        if (compareThreadItems(current, item) === 0) {
          arr[existingIndex] = item;
          continue;
        }
        // Ordering key changed, but neighbors still bracket the new key in O(1).
        const fitsAfterPrev =
          existingIndex === 0 ||
          compareThreadItems(arr[existingIndex - 1], item) <= 0;
        const fitsBeforeNext =
          existingIndex === arr.length - 1 ||
          compareThreadItems(item, arr[existingIndex + 1]) <= 0;
        if (fitsAfterPrev && fitsBeforeNext) {
          arr[existingIndex] = item;
          continue;
        }

        // Ordering key moved past a neighbor: binary-search only the side it moved toward.
        if (!fitsAfterPrev) {
          let low = 0;
          let high = existingIndex;
          while (low < high) {
            const middle = (low + high) >>> 1;
            if (compareThreadItems(arr[middle], item) <= 0) low = middle + 1;
            else high = middle;
          }
          for (let i = existingIndex; i > low; i--) {
            const shifted = arr[i - 1];
            arr[i] = shifted;
            this.indexById.set(shifted.threadId, i);
          }
          arr[low] = item;
          this.indexById.set(item.threadId, low);
        } else {
          let low = existingIndex + 1;
          let high = arr.length;
          while (low < high) {
            const middle = (low + high) >>> 1;
            if (compareThreadItems(arr[middle], item) <= 0) low = middle + 1;
            else high = middle;
          }
          const target = low - 1;
          for (let i = existingIndex; i < target; i++) {
            const shifted = arr[i + 1];
            arr[i] = shifted;
            this.indexById.set(shifted.threadId, i);
          }
          arr[target] = item;
          this.indexById.set(item.threadId, target);
        }
      } else {
        const arr = ensureMutable();
        const insertAt = lowerBound(arr, item);
        arr.splice(insertAt, 0, item);
        for (let i = insertAt; i < arr.length; i++) {
          this.indexById.set(arr[i].threadId, i);
        }
      }
    }

    return this.list;
  }
}

/** Preserve unchanged positions; insert only additions and changed ordering keys.
 * A preference-only feed update must never prepend an ordinary conversation. */
export function mergeThreadItems(
  items: ConversationItem[],
  updates: ConversationItem[],
): ConversationItem[] {
  const index = new ThreadOrderIndex();
  index.reset(items);
  const merged = index.applyUpdates(updates);
  return merged === items ? items.slice() : merged;
}
