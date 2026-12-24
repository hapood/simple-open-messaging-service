export function motionGeometry(
  viewport: HTMLElement,
  content: HTMLElement,
  residual: number,
) {
  const transform = content.style.transform;
  content.style.transform = '';
  try {
    return {
      position: viewport.scrollTop + residual,
      maximum: Math.max(0, viewport.scrollHeight - viewport.clientHeight),
    };
  } finally {
    content.style.transform = transform;
  }
}

/** Compensation is purely geometric: never change the player's integration state. */
export function positionGeometry(
  viewport: HTMLElement,
  content: HTMLElement,
  position: number,
) {
  content.style.transform = '';
  const maximum = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  viewport.scrollTop = Math.max(0, Math.min(maximum, position));
  const residual = position - viewport.scrollTop;
  content.style.transform = `translateY(${-residual}px)`;
  return residual;
}

export interface RowBoundary {
  readonly renderId: string;
  readonly top: number;
}

/** Probe in layout coordinates so overlays and animated transforms cannot intercept the hit. */
export function midpointBoundary(entries: HTMLElement, position: number, height: number): RowBoundary | undefined {
  const rows = entries.children;
  if (!rows.length) return;
  const midpoint = position + height / 2;
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    const row = rows[middle] as HTMLElement;
    if (row.offsetTop <= midpoint) low = middle;
    else high = middle - 1;
  }
  const row = rows[low] as HTMLElement;
  const renderId = row.dataset['renderId'];
  if (!renderId) throw new Error('Missing chat entry identity');
  return { renderId, top: row.offsetTop - position };
}

/** If the entire right side disappeared, its boundary is the end of the list. */
export function boundaryPosition(entries: HTMLElement, firstRight: string | undefined, top: number) {
  if (!firstRight) return entries.offsetTop + entries.offsetHeight - top;
  const row = entries.querySelector<HTMLElement>(`:scope > [data-render-id="${CSS.escape(firstRight)}"]`);
  if (!row) throw new Error('Missing rendered right boundary');
  return row.offsetTop - top;
}
