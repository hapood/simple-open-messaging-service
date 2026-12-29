import type { ListEntry } from '../../lib/chat-box/chatbox-entry.contract';

/** The day starts at the date's natural position even while its label is pinned. */
export function entryTop(row: HTMLElement): number {
  return row.classList.contains('msg-entry-date') ? row.parentElement!.offsetTop : row.offsetTop;
}

export function entryElement(container: HTMLElement, renderId: string) {
  return container.querySelector<HTMLElement>(`[data-render-id="${CSS.escape(renderId)}"]`);
}

/** Entries are ordered by seq. A partially visible album represents its members
 * together; structural rows and pending Activity never advance the cursor. */
export function visibleReadSeq(
  entries: readonly ListEntry[],
  container: HTMLElement,
  x: number,
  top: number,
  bottom: number,
): number | undefined {
  if (bottom <= top) return;
  const hit = container.ownerDocument.elementFromPoint(x, bottom - 1);
  const row = hit?.closest<HTMLElement>('.msg-entry[data-render-id]');
  if (!row || !container.contains(row)) return;
  const index = Number(row.dataset['entryIndex']);
  if (entries[index]?.renderId !== row.dataset['renderId']) return;
  // Direct hit in the common case. Only structural hits (including gaps) need
  // to step back, and only while the preceding row can still be visible.
  let node = row;
  for (let i = index; i >= 0; i--) {
    const entry = entries[i];
    if (entry.kind === 'message') return entry.message.seq;
    if (entry.kind === 'album') return entry.messages.at(-1)?.seq;
    if (node.getBoundingClientRect().top <= top) return;
    if (!i) return;
    const previous = entryElement(container, entries[i - 1].renderId);
    if (!previous) return;
    node = previous;
  }
  return undefined;
}

export interface ViewportScrollMetrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly position: number;
  readonly maximum: number;
}

/** Read viewport scroll geometry without dirtying styles when no overscroll transform is active. */
export function readViewportMetrics(
  viewport: HTMLElement,
  content: HTMLElement,
  residual: number,
): ViewportScrollMetrics {
  const transform = content.style.transform;
  if (!transform) {
    const scrollTop = viewport.scrollTop;
    const scrollHeight = viewport.scrollHeight;
    const clientHeight = viewport.clientHeight;
    return {
      scrollTop,
      scrollHeight,
      clientHeight,
      position: scrollTop + residual,
      maximum: Math.max(0, scrollHeight - clientHeight),
    };
  }
  content.style.transform = '';
  try {
    const scrollTop = viewport.scrollTop;
    const scrollHeight = viewport.scrollHeight;
    const clientHeight = viewport.clientHeight;
    return {
      scrollTop,
      scrollHeight,
      clientHeight,
      position: scrollTop + residual,
      maximum: Math.max(0, scrollHeight - clientHeight),
    };
  } finally {
    content.style.transform = transform;
  }
}

export function motionGeometry(
  viewport: HTMLElement,
  content: HTMLElement,
  residual: number,
) {
  const { position, maximum } = readViewportMetrics(viewport, content, residual);
  return { position, maximum };
}

/** Compensation is purely geometric: never change the player's integration state.
 * Keep style.transform empty for every in-bounds target so normal scrolling neither
 * promotes the full message list into an oversized GPU layer nor dirties styles. */
export function positionGeometry(
  viewport: HTMLElement,
  content: HTMLElement,
  position: number,
) {
  // Clear before reading geometry: a downward (top-overscroll) compensation
  // translate inflates the scrollable overflow Chromium reports, so maximum
  // must be measured with the transform absent.
  if (content.style.transform) content.style.transform = '';
  const maximum = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  const clamped = Math.max(0, Math.min(maximum, position));
  if (viewport.scrollTop !== clamped) viewport.scrollTop = clamped;
  // scrollTop is snapped to the device-pixel grid when the device pixel ratio is
  // fractional, so an in-bounds write can land a sub-pixel away from the requested
  // position. Compensation is therefore keyed to the boundary check itself — only
  // a target beyond [0, maximum] is overscroll — never to the landing scrollTop,
  // which would fold quantization noise into a permanently active sub-pixel
  // transform and force every metrics read through the clear/restore slow path.
  const overscroll = position < 0 || position > maximum;
  const nextTransform = overscroll
    ? `translateY(${clamped - position}px)`
    : '';
  if (content.style.transform !== nextTransform) {
    content.style.transform = nextTransform;
  }
  return overscroll ? position - clamped : 0;
}

export interface RowBoundary {
  readonly renderId: string;
  readonly top: number;
}

/** Probe in layout coordinates so overlays and animated transforms cannot intercept the hit. */
export function midpointBoundary(entries: HTMLElement, position: number, height: number, flat?: readonly ListEntry[]): RowBoundary | undefined {
  const count = flat?.length ?? entries.children.length;
  if (!count) return;
  const rowAt = (index: number) => flat
    ? entryElement(entries, flat[index].renderId)!
    : entries.children[index] as HTMLElement;
  const midpoint = position + height / 2;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    const row = rowAt(middle);
    if (entryTop(row) <= midpoint) low = middle;
    else high = middle - 1;
  }
  const row = rowAt(low);
  const renderId = row.dataset['renderId'];
  if (!renderId) throw new Error('Missing chat entry identity');
  return { renderId, top: entryTop(row) - position };
}

/** If the entire right side disappeared, its boundary is the end of the list. */
export function boundaryPosition(entries: HTMLElement, firstRight: string | undefined, top: number) {
  if (!firstRight) return entries.offsetTop + entries.offsetHeight - top;
  const row = entryElement(entries, firstRight);
  if (!row) throw new Error('Missing rendered right boundary');
  return entryTop(row) - top;
}
