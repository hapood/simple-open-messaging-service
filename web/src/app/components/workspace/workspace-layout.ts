import type { TabId } from '../../services/workspace-tab';

export const MIN_PANE_WIDTH = 360;

/** Only distribute the space above the minimum. Saved ratios stay valid on shrink. */
export function columnEdges(count: number, width: number, ratios?: readonly number[]): number[] {
  if (count <= 1) return [0, 100];
  const spare = Math.max(0, width - count * MIN_PANE_WIDTH);
  return Array.from({ length: count + 1 }, (_, i) => {
    if (!spare || !ratios || ratios.length !== count + 1) return 100 * i / count;
    return 100 * (i * MIN_PANE_WIDTH + spare * ratios[i]) / width;
  });
}

/** Tab order and column order are independent. Resizing never evicts a tab. */
export function arrangePanes(
  tabs: readonly TabId[], current: readonly TabId[], limit: number,
  selected: TabId | null, replace: TabId | null = null,
): TabId[] {
  const visible = current.filter(id => tabs.includes(id));
  if (selected && tabs.includes(selected) && !visible.includes(selected)) {
    const index = replace ? visible.indexOf(replace) : -1;
    if (index >= 0) visible[index] = selected;
    else visible.unshift(selected);
  }
  if (selected && visible.indexOf(selected) >= limit) visible[limit - 1] = selected;
  for (const id of tabs) {
    if (visible.length >= limit) break;
    if (!visible.includes(id)) visible.push(id);
  }
  return visible.slice(0, limit);
}
