import type { BrowserClientStorage } from './browser-client-storage';
import { synchronizeStateFeed } from './worker-state-feed-sync';

/** Synchronize account facts for UI consumers; state feeds do not project OS notifications. */
export async function syncPushState(
  storage: Pick<BrowserClientStorage, 'readAccountState' | 'applyStateFeedPage' | 'advanceStateFeedTarget' | 'withStateFeedLock'>,
  target: number,
  request: Parameters<typeof synchronizeStateFeed>[2],
): Promise<{ cursor: number; error?: unknown }> {
  return storage.withStateFeedLock(async () => {
    let error: unknown;
    try {
      await synchronizeStateFeed(storage, target, request);
    } catch (failure) {
      error = failure;
    }
    const after = await storage.readAccountState();
    return {
      cursor: after.stateFeedId ?? 0,
      ...(error ? { error } : {}),
    };
  });
}
