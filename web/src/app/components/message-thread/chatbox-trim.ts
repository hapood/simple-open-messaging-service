import type {
  ListEntry,
  SpinnerEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import { uuid } from '../../lib/uuid';
import { entryBoundary } from '../message-cards/transform-chat-entries';
import {
  presentMedia,
  separators,
  type PresentationContext,
} from './chatbox-presentation';

function spinner(older: boolean, cursor: number): SpinnerEntry {
  return {
    kind: 'spinner',
    renderId: uuid(),
    requestId: uuid(),
    cursor,
    slot: older ? 'top-spinner' : 'bottom-spinner',
    direction: older ? 'older' : 'newer',
  };
}

// Presentation emits at most one date followed by one unread divider per row.
function beforeLabels(entries: readonly ListEntry[], index: number) {
  if (entries[index - 1]?.kind === 'unread') index--;
  if (entries[index - 1]?.kind === 'date') index--;
  return index;
}

function afterLabels(entries: readonly ListEntry[], index: number) {
  if (entries[index]?.kind === 'date') index++;
  if (entries[index]?.kind === 'unread') index++;
  return index;
}

/** Repair only the two cuts in the committed window. Outer padding stays mounted. */
export function trimEdges(
  entries: readonly ListEntry[],
  start: number,
  end: number,
  context: PresentationContext,
) {
  const tail = entries.at(-1);
  if (
    tail?.kind === 'activity' ||
    (tail?.kind === 'spinner' && tail.activity)
  ) {
    end = entries.length;
  }
  const top = start > 0;
  const bottom = end < entries.length;
  if (!top && !bottom) return;
  if (top) start = afterLabels(entries, start);
  if (bottom) end = beforeLabels(entries, end);
  if (start >= end) return;

  const retained = entries.slice(start, end);
  const last = retained.at(-1)!;
  let headIndex = -1;
  if (top) {
    const cursor = entryBoundary(retained[0], true);
    if (cursor === undefined) return;
    // Gaps supply the cursor, but the first media row owns the day and divider.
    const index = retained.findIndex(
      (row) => row.kind === 'message' || row.kind === 'album',
    );
    const first = retained[index];
    if (first?.kind === 'message' || first?.kind === 'album') {
      const labelStart = beforeLabels(retained, index);
      const date = entries[beforeLabels(entries, start + index)];
      const unread = entries[start + index - 1];
      const labels = separators(
        first,
        undefined,
        context.unread,
        date?.kind === 'date' ? date : undefined,
        unread?.kind === 'unread' ? unread : undefined,
      );
      const prefix: ListEntry[] = [];
      if (labels.date) prefix.push(labels.date);
      if (labels.divider) prefix.push(labels.divider);
      retained[index] = presentMedia(
        undefined,
        first,
        retained[afterLabels(retained, index + 1)],
        !!labels.divider,
        context,
      );
      retained.splice(labelStart, index - labelStart, ...prefix);
      headIndex = start + index;
    }
    retained.unshift(spinner(true, cursor));
  }
  if (bottom) {
    const cursor = entryBoundary(last, false);
    if (cursor === undefined) return;
    const index = retained.length - 1;
    // A lone media row was already projected with both neighbours absent.
    if (
      end - 1 !== headIndex &&
      (last.kind === 'message' || last.kind === 'album')
    ) {
      const previous = retained[beforeLabels(retained, index) - 1];
      retained[index] = presentMedia(
        previous,
        last,
        undefined,
        retained[index - 1]?.kind === 'unread',
        context,
      );
    }
    retained.push(spinner(false, cursor));
  }
  return { entries: retained, bottom };
}
