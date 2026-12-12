import type { WorkspacePageKey } from '../../services/workspace-page';
export type PageId = WorkspacePageKey;

/** Live workspace page instances. Tabs are a separate list and are not all instantiated. */
export const CHAT_POOL_CAPACITY = 5;

export interface ChatPoolSlot {
  readonly id: number;
  readonly pageKey: PageId | undefined;
  readonly usedAt: number;
}

export interface ChatStage {
  readonly pool: readonly ChatPoolSlot[];
  /** Left-to-right tabs. A tab does not have to occupy a pool slot. */
  readonly order: readonly PageId[];
  /** Tab the UI operations selected. Empty means the wrapper should leave. */
  readonly targetPageKey: PageId | undefined;
  /** Pool instance currently in front. Stays set through the leave slide. */
  readonly actualPageKey: PageId | undefined;
  readonly frontSlotId: number | undefined;
  readonly nextId: number;
  readonly clock: number;
}

export function emptyChatStage(): ChatStage {
  return {
    pool: [],
    order: [],
    targetPageKey: undefined,
    actualPageKey: undefined,
    frontSlotId: undefined,
    nextId: 1,
    clock: 0,
  };
}

/** Move a tab that sits in the overflow to the left edge, then switch to it. */
export function revealTab(stage: ChatStage, pageKey: PageId): ChatStage {
  if (!stage.order.includes(pageKey)) return stage;
  const order = [pageKey, ...stage.order.filter((id) => id !== pageKey)];
  return resolvePool({ ...stage, order, targetPageKey: pageKey });
}

/** Tab click. Selects an open tab, then resolves its chat box in the pool. */
export function switchChat(stage: ChatStage, pageKey: PageId): ChatStage {
  if (!stage.order.includes(pageKey)) return stage;
  return resolvePool({ ...stage, targetPageKey: pageKey });
}

/** Notification open. An existing tab is a switch; otherwise the tab is inserted, then the pool resolves. */
export function openChatTab(stage: ChatStage, pageKey: PageId): ChatStage {
  if (stage.order.includes(pageKey)) return switchChat(stage, pageKey);
  return resolvePool({
    ...stage,
    order: [pageKey, ...stage.order],
    targetPageKey: pageKey,
  });
}

/** Thread-list replace. Rewrites the active tab, then the pool resolves the new thread. */
export function replaceChatTarget(
  stage: ChatStage,
  pageKey: PageId,
): ChatStage {
  if (stage.order.includes(pageKey)) return switchChat(stage, pageKey);
  if (stage.targetPageKey === undefined) return openChatTab(stage, pageKey);
  return resolvePool({
    ...stage,
    order: stage.order.map((id) =>
      id === stage.targetPageKey ? pageKey : id,
    ),
    targetPageKey: pageKey,
  });
}

/** @deprecated Use {@link openChatTab}. Kept so existing call sites stay explicit at the wrapper. */
export function setChatTarget(
  stage: ChatStage,
  pageKey: PageId | undefined,
): ChatStage {
  if (pageKey === undefined) return beginExit(stage);
  return openChatTab(stage, pageKey);
}

/** Remove one tab. A pool binding for that thread is released. The active tab moves to its right, falling back to its left. */
export function closeChatItem(stage: ChatStage, pageKey: PageId): ChatStage {
  if (!stage.order.includes(pageKey)) return stage;
  const index = stage.order.indexOf(pageKey);
  const order = stage.order.filter((id) => id !== pageKey);
  const closingActive =
    stage.targetPageKey === pageKey || stage.actualPageKey === pageKey;
  if (!closingActive) {
    return resolvePool({ ...stage, order });
  }
  const neighbor = stage.order[index + 1] ?? stage.order[index - 1];
  if (neighbor === undefined) return beginExit({ ...stage, order });
  return resolvePool({ ...stage, order, targetPageKey: neighbor });
}

/** Drop the leaving instance after the slide has reached the hidden end. */
export function finishChatExit(stage: ChatStage): ChatStage {
  if (stage.targetPageKey !== undefined) return stage;
  if (stage.actualPageKey === undefined && stage.frontSlotId === undefined) {
    return stage;
  }
  return {
    ...stage,
    actualPageKey: undefined,
    frontSlotId: undefined,
    pool: stage.pool.map((slot) =>
      slot.pageKey === undefined ? slot : { ...slot, pageKey: undefined },
    ),
  };
}

function beginExit(stage: ChatStage): ChatStage {
  return releaseUnreferenced({
    ...stage,
    targetPageKey: undefined,
    order: [],
  });
}

function resolvePool(stage: ChatStage): ChatStage {
  const released = releaseUnreferenced(stage);
  if (released.targetPageKey === undefined) return released;
  return bindTarget(released, released.targetPageKey);
}

function releaseUnreferenced(stage: ChatStage): ChatStage {
  const open = new Set(stage.order);
  return {
    ...stage,
    pool: stage.pool.map((slot) => {
      if (slot.pageKey === undefined || open.has(slot.pageKey)) return slot;
      if (
        stage.targetPageKey === undefined &&
        slot.id === stage.frontSlotId
      ) {
        return slot;
      }
      return { ...slot, pageKey: undefined };
    }),
  };
}

function bindTarget(stage: ChatStage, pageKey: PageId): ChatStage {
  const clock = stage.clock + 1;
  const existing = stage.pool.find((slot) => slot.pageKey === pageKey);
  if (existing) {
    return {
      ...stage,
      actualPageKey: pageKey,
      frontSlotId: existing.id,
      clock,
      pool: stage.pool.map((slot) =>
        slot.id === existing.id ? { ...slot, usedAt: clock } : slot,
      ),
    };
  }
  const created = ensureSlot(stage, pageKey);
  return {
    ...created.stage,
    actualPageKey: pageKey,
    frontSlotId: created.slotId,
    clock,
    pool: created.stage.pool.map((slot) =>
      slot.id === created.slotId ? { ...slot, pageKey, usedAt: clock } : slot,
    ),
  };
}

function ensureSlot(
  stage: ChatStage,
  pageKey: PageId,
): { stage: ChatStage; slotId: number } {
  const idle = stage.pool.find((slot) => slot.pageKey === undefined);
  if (idle) return { stage, slotId: idle.id };
  if (stage.pool.length < CHAT_POOL_CAPACITY) {
    const id = stage.nextId;
    return {
      slotId: id,
      stage: {
        ...stage,
        nextId: id + 1,
        pool: [...stage.pool, { id, pageKey: undefined, usedAt: 0 }],
      },
    };
  }
  const victims = stage.pool.filter((slot) => slot.pageKey !== pageKey);
  const source = victims.length > 0 ? victims : stage.pool;
  const oldest = source.reduce((best, slot) =>
    slot.usedAt < best.usedAt ? slot : best,
  );
  return { stage, slotId: oldest.id };
}
