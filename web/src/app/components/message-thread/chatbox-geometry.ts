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

export function captureAnchor(entries: HTMLElement, position: number) {
  const children = Array.from(entries.children) as HTMLElement[];
  if (!children.length) return undefined;
  const visible = children.findIndex(
    (child) => child.offsetTop + child.offsetHeight > position,
  );
  const index = visible < 0 ? children.length - 1 : visible;
  return Object.freeze({ index, top: children[index].offsetTop - position });
}

/** Keep the original source split even if its anchor was removed. */
export function baselinePosition(
  entries: HTMLElement,
  split: number,
  top: number,
) {
  let baseline = entries.offsetTop;
  for (let i = 0; i < split; i++)
    baseline += (entries.children[i] as HTMLElement).offsetHeight;
  return baseline - top;
}
