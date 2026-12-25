import { signal } from '@angular/core';
import { describe, expect, it } from 'vitest';
import { directShowcaseMessages } from '../../../playground/showcase-fixtures';
import type {
  AppliedEntry,
  MessageEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import { presentMedia, type PresentationContext } from './chatbox-presentation';
import { trimEdges } from './chatbox-trim';

const context: PresentationContext = {
  account: undefined,
  group: true,
  showSelf: true,
  profile: undefined,
  selections: signal(new Set<number>()),
  unread: null,
};

type AppliedMessage = MessageEntry & AppliedEntry;

function rows() {
  const raw = Array.from(
    { length: 6 },
    (_, i): AppliedMessage => ({
      groupId: 'group',
      kind: 'message',
      renderId: String(i),
      selections: context.selections,
      message: {
        ...directShowcaseMessages[0],
        seq: i + 1,
        contentType: 'PURE_TEXT',
        content: null,
        quoteTarget: undefined,
      },
      view: { isGroupStart: false, isShowHead: false, hasAvatarColumn: true, groupPosition: 'body' },
    }),
  );
  return raw.map(
    (row, i) =>
      presentMedia(raw[i - 1], row, raw[i + 1], false, context) as AppliedMessage,
  );
}

describe('local trim presentation', () => {
  it('matches full neighbour projection at both edges, retaining interior identities', () => {
    const original = rows();
    const cut = trimEdges(original, 1, 5, context)!;
    const kept = original.slice(1, 5);
    expect(cut.entries.slice(2, -1)).toEqual(
      kept.map((row, i) =>
        presentMedia(kept[i - 1], row, kept[i + 1], false, context),
      ),
    );
    expect(cut.entries[3]).toBe(original[2]);
    expect(cut.entries[4]).toBe(original[3]);
    expect(cut.entries[0]).toMatchObject({ slot: 'top-spinner', cursor: 2 });
    expect(cut.entries.at(-1)).toMatchObject({
      slot: 'bottom-spinner',
      cursor: 5,
    });
  });

  it('restores date and unread once and handles a single retained row', () => {
    const original = rows();
    const cut = trimEdges(original, 2, 3, { ...context, unread: 2 })!;
    expect(cut.entries.map((row) => row.kind)).toEqual([
      'spinner',
      'unread',
      'date',
      'message',
      'spinner',
    ]);
    expect(cut.entries[3]).toMatchObject({
      view: { groupPosition: 'single', isShowHead: true },
    });
  });

  it('keeps an album whole and drops dangling labels at the bottom', () => {
    const original = rows();
    const messages = [original[1].message, original[2].message] as const;
    const album: AppliedEntry = {
      kind: 'album',
      renderId: 'album',
      groupId: 'album-group',
      messages,
      selections: context.selections,
      view: original[1].view,
    };
    const cut = trimEdges(
      [original[0], album, { kind: 'unread', renderId: 'u', groupId: 'u' }, original[3]],
      1,
      3,
      context,
    )!;
    expect(cut.entries.map((row) => row.kind)).toEqual([
      'spinner',
      'date',
      'album',
      'spinner',
    ]);
    expect(cut.entries.at(-1)).toMatchObject({ cursor: 3 });
    const row = cut.entries[2];
    expect(row.kind === 'album' && row.messages).toBe(messages);
  });

  it('restores a direct-chat avatar at the head without changing the next row', () => {
    const original = rows();
    const cut = trimEdges(original, 2, original.length, {
      ...context,
      group: false,
    })!;
    expect(cut.entries[2]).toMatchObject({
      renderId: original[2].renderId,
      view: { isGroupStart: true, isShowHead: true, groupPosition: 'head' },
    });
    expect(cut.entries[3]).toBe(original[3]);
  });

  it('moves the group avatar to the new tail without rebuilding the head', () => {
    const original = rows();
    const cut = trimEdges(original, 0, 4, context)!;
    expect(cut.entries[0]).toBe(original[0]);
    expect(cut.entries[3]).toMatchObject({
      renderId: original[3].renderId,
      view: { isGroupStart: false, isShowHead: true, groupPosition: 'tail' },
    });
  });

  it('keeps gap anchors above the newly inserted date and unread labels', () => {
    const original = rows();
    const gap: AppliedEntry = {
      kind: 'gap',
      renderId: 'g',
      groupId: 'g',
      data: { kind: 'serverGap', left: 1, right: 2, state: 'SERVER_PENDING' },
    };
    const cut = trimEdges([original[0], gap, original[2], original[3]], 1, 4, {
      ...context,
      unread: 2,
    })!;
    expect(cut.entries[1]).toBe(gap);
    expect(cut.entries[4]).toMatchObject({
      renderId: original[2].renderId,
    });
    expect(cut.entries.map((row) => row.kind)).toEqual([
      'spinner',
      'gap',
      'unread',
      'date',
      'message',
      'message',
    ]);
  });

  it('replaces the bottom paging request without storing activity on the spinner', () => {
    const entries: AppliedEntry[] = [
      ...rows(),
      {
        kind: 'spinner',
        slot: 'bottom-spinner',
        direction: 'newer',
        renderId: 's',
        groupId: 's',
        requestId: 'r',
        cursor: 6,
      },
    ];
    const cut = trimEdges(entries, 0, 3, context)!;
    const next = cut.entries.at(-1)!;
    expect(cut.bottom).toBe(true);
    expect(next).toMatchObject({ kind: 'spinner', cursor: 3, slot: 'bottom-spinner' });
    expect(next.renderId).not.toBe('s');
    const previous = entries.at(-1)!;
    if (next.kind !== 'spinner' || previous.kind !== 'spinner') throw new Error('Expected spinners');
    expect(next).not.toHaveProperty('activity');
    expect(next.requestId).not.toBe(previous.requestId);
  });
});
