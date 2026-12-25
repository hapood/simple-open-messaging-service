import type {
  AppliedEntry,
  ListEntry,
  SpinnerEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import { uuid } from '../../lib/uuid';
import { entryBoundary } from '../message-cards/transform-chat-entries';
import {
  applied,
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

// The date stays next to its media row, after any unread divider.
function beforeLabels(entries: readonly ListEntry[], index: number) {
  if (entries[index - 1]?.kind === 'date') index--;
  if (entries[index - 1]?.kind === 'unread') index--;
  return index;
}

function afterLabels(entries: readonly ListEntry[], index: number) {
  if (entries[index]?.kind === 'unread') index++;
  if (entries[index]?.kind === 'date') index++;
  return index;
}

/** Repair only the two cuts in the committed window. Outer padding stays mounted. */
export function trimEdges(
  entries: readonly AppliedEntry[],
  start: number,
  end: number,
  context: PresentationContext,
) {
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
      const unread = entries[beforeLabels(entries, start + index)];
      const date = entries[start + index - 1];
      const labels = separators(
        first,
        undefined,
        context.unread,
        date?.kind === 'date' ? date : undefined,
        unread?.kind === 'unread' ? unread : undefined,
      );
      const prefix: AppliedEntry[] = [];
      if (labels.divider) prefix.push(applied(labels.divider));
      if (labels.date) prefix.push(applied(labels.date));
      retained[index] = applied(presentMedia(
        undefined,
        first,
        retained[afterLabels(retained, index + 1)],
        !!labels.divider,
        context,
      ), first.groupId);
      retained.splice(labelStart, index - labelStart, ...prefix);
      headIndex = start + index;
    }
    retained.unshift(applied(spinner(true, cursor)));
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
      const labelStart = beforeLabels(retained, index);
      const previous = retained[labelStart - 1];
      retained[index] = applied(presentMedia(
        previous,
        last,
        undefined,
        retained[labelStart]?.kind === 'unread',
        context,
      ), last.groupId);
    }
    retained.push(applied(spinner(false, cursor)));
  }
  return { entries: retained, bottom };
}
