import type { AppliedEntry, DateEntry } from '../../lib/chat-box/chatbox-entry.contract';

type Media = Extract<AppliedEntry, { kind: 'message' | 'album' }>;
type Structural = Exclude<AppliedEntry, Media | DateEntry>;
interface RenderGroup {
  kind: 'group';
  id: string;
  start: number;
  entries: Media[];
}
interface RenderDay {
  date?: DateEntry;
  start: number;
  groups: (RenderGroup | {kind: 'row'; id: string; start: number; entry: Structural})[];
}

/** Activity is a sibling of the days so date changes never remount its request. */
export function buildRenderGroups(entries: readonly AppliedEntry[]) {
  const days: RenderDay[] = [];
  let day: RenderDay | undefined;
  let group: RenderGroup | undefined;
  let activity: Extract<AppliedEntry, { kind: 'activity' }> | undefined;
  for (const [index, entry] of entries.entries()) {
    if (entry.kind === 'activity') {
      activity = entry;
      continue;
    }
    if (!day || entry.kind === 'date') {
      day = { start: index, groups: [] };
      days.push(day);
      group = undefined;
      if (entry.kind === 'date') {
        day.date = entry;
        continue;
      }
    }
    const id = entry.groupId;
    if (entry.kind !== 'message' && entry.kind !== 'album') {
      day.groups.push({ kind: 'row', id, start: index, entry });
      group = undefined;
      continue;
    }
    if (!group || group.id !== id) {
      group = { kind: 'group', id, start: index, entries: [] };
      day.groups.push(group);
    }
    group.entries.push(entry);
  }
  return { days, activity: activity ? [activity] : [] };
}
