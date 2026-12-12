import { workspacePageKey } from '../../services/workspace-page';
import type { PageId } from './chat-stage';
const key = (threadId: number) => workspacePageKey({ kind: 'chat', threadId });
import {
  closeChatItem,
  emptyChatStage,
  finishChatExit,
  openChatTab,
  replaceChatTarget,
  revealTab,
  setChatTarget,
  switchChat,
  type ChatStage,
} from './chat-stage';

function ids(stage: ChatStage): (PageId | undefined)[] {
  return stage.pool.map((slot) => slot.pageKey);
}

describe('chat stage', () => {
  it('switches an existing tab and reuses its pool instance', () => {
    let stage = openChatTab(emptyChatStage(), key(1));
    stage = openChatTab(stage, key(2));
    const first = stage.pool.find((slot) => slot.pageKey === key(1))!;
    stage = switchChat(stage, key(1));
    expect(stage.order).toEqual([2, 1].map(key));
    expect(stage.targetPageKey).toBe(key(1));
    expect(stage.frontSlotId).toBe(first.id);
    expect(ids(stage)).toEqual([1, 2].map(key));
  });

  it('opens a new tab, and a later open of that tab is only a switch', () => {
    let stage = openChatTab(emptyChatStage(), key(1));
    stage = openChatTab(stage, key(2));
    stage = openChatTab(stage, key(2));
    expect(stage.order).toEqual([2, 1].map(key));
    expect(stage.actualPageKey).toBe(key(2));
    expect(stage.pool).toHaveLength(2);
  });

  it('keeps a tab after its instance is reused for a newer chat', () => {
    let stage = emptyChatStage();
    for (const threadId of [1, 2, 3, 4, 5]) {
      stage = openChatTab(stage, key(threadId));
    }
    stage = openChatTab(stage, key(6));
    expect(stage.order).toEqual([6, 5, 4, 3, 2, 1].map(key));
    expect(stage.pool).toHaveLength(5);
    expect(ids(stage)).not.toContain(key(1));
    expect(stage.order).toContain(key(1));
    expect(stage.actualPageKey).toBe(key(6));
  });

  it('replaces the active tab, then resolves the new thread in the pool', () => {
    let stage = openChatTab(openChatTab(emptyChatStage(), key(1)), key(2));
    stage = replaceChatTarget(stage, key(4));
    expect(stage.order).toEqual([4, 1].map(key));
    expect(stage.targetPageKey).toBe(key(4));
    expect(ids(stage)).toContain(key(4));
    expect(ids(stage)).not.toContain(key(2));
    expect(ids(stage)).toContain(key(1));
  });

  it('keeps the leaving instance until the slide ends, then clears it', () => {
    let stage = openChatTab(openChatTab(emptyChatStage(), key(1)), key(2));
    stage = setChatTarget(stage, undefined);
    expect(stage.targetPageKey).toBeUndefined();
    expect(stage.order).toEqual([]);
    expect(stage.actualPageKey).toBe(key(2));
    expect(ids(stage).filter((id) => id !== undefined)).toEqual([2].map(key));
    stage = finishChatExit(stage);
    expect(stage.actualPageKey).toBeUndefined();
    expect(ids(stage).every((id) => id === undefined)).toBe(true);
  });

  it('moves an overflow tab to the left edge when it is shown', () => {
    let stage = emptyChatStage();
    for (const threadId of [1, 2, 3]) stage = openChatTab(stage, key(threadId));
    stage = revealTab(stage, key(1));
    expect(stage.order).toEqual([1, 3, 2].map(key));
    expect(stage.targetPageKey).toBe(key(1));
  });

  it('closing the middle tab prefers its right neighbor', () => {
    let stage = emptyChatStage();
    for (const threadId of [1, 2, 3]) stage = openChatTab(stage, key(threadId));
    stage = switchChat(stage, key(2));
    stage = closeChatItem(stage, key(2));
    expect(stage.targetPageKey).toBe(key(1));
  });

  it('closing the last tab falls back to its left neighbor', () => {
    let stage = openChatTab(openChatTab(openChatTab(emptyChatStage(), key(1)), key(2)), key(3));
    expect(stage.order).toEqual([3, 2, 1].map(key));
    stage = switchChat(stage, key(1));
    stage = closeChatItem(stage, key(1));
    expect(stage.targetPageKey).toBe(key(2));
    expect(stage.order).toEqual([3, 2].map(key));
    stage = closeChatItem(stage, key(3));
    expect(stage.targetPageKey).toBe(key(2));
    expect(stage.order).toEqual([2].map(key));
  });
});
