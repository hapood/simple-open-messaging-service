import { describe, expect, it } from 'vitest';
import { signal } from '@angular/core';
import { directShowcaseMessages } from '../../../playground/showcase-fixtures';
import type { AppliedEntry, ListEntry, MessageEntry } from '../../lib/chat-box/chatbox-entry.contract';
import { groupWriter, separators } from './chatbox-presentation';

const selections = signal(new Set<number>());
function row(seq: number, head: boolean): MessageEntry {
  return {
    kind: 'message', renderId: String(seq), selections,
    message: { ...directShowcaseMessages[0], contentType: 'PURE_TEXT', content: null, seq, createdAt: 1700000000000 + seq },
    view: { hasAvatarColumn: true, isGroupStart: head, isShowHead: head, groupPosition: head ? 'head' : 'body' },
  };
}

function write(...rows: ListEntry[]) {
  const output: AppliedEntry[] = [];
  rows.forEach(groupWriter(output));
  return output;
}

describe('applied chat identity', () => {
  it('retains the surviving group across multi-row prepend, head deletion, split and merge', () => {
    const [head, tail] = write(row(3, true), row(4, false));
    const id = head.groupId;
    expect(id).toMatch(/^[\da-f-]{36}$/);
    const extended = write(row(1, true), row(2, false), { ...head, ...row(3, false) }, tail);
    expect(extended.map(entry => entry.groupId)).toEqual([id, id, id, id]);
    expect(extended[3]).toBe(tail);
    const split = write({ ...extended[1], ...row(2, true) }, head, tail);
    expect(split[0].groupId).toBe(id);
    expect(split[1].groupId).not.toBe(id);
    expect(split[2].groupId).toBe(split[1].groupId);
    const merged = write(split[0], { ...split[1], ...row(3, false) }, split[2]);
    expect(merged.map(entry => entry.groupId)).toEqual([id, id, id]);
  });

  it('derives independent UUIDs from the day and read boundary, not the first surviving row', () => {
    const first = separators(row(3, true), undefined, 2);
    const next = separators(row(4, true), undefined, 2);
    expect(next.date?.renderId).toBe(first.date?.renderId);
    expect(next.divider?.renderId).toBe(first.divider?.renderId);
    expect(next.divider?.renderId).not.toBe(first.date?.renderId);
    for (const entry of write(next.date!, next.divider!)) {
      expect(entry.groupId).toBe(entry.renderId);
      expect(entry.groupId).toMatch(/^[\da-f-]{36}$/);
    }
  });
});
