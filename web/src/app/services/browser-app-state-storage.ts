import type { AppStateKeyValueStorage } from './app-state-storage';
import { openClientDb } from './preference-storage';

/** Browser and worker app state shares the settings connection and format reset.
 * Lifecycle mutations stay in one IDB transaction; native lifecycle belongs to Rust. */
export class BrowserAppStateStorage implements AppStateKeyValueStorage {
  /** One coherent browser snapshot, including lifecycle and its bound identity. */
  async readSnapshot(): Promise<ReadonlyMap<string, unknown>> {
    const db = await openClientDb();
    const tx = db.transaction('app_state', 'readonly');
    const rows = await tx.store.getAll();
    await tx.done;
    return new Map(rows.map(({ key, value }) => [key, value]));
  }

  /** Synchronous mutation inside one IDB transaction; never perform external work here. */
  async update<T>(change: (state: Map<string, unknown>) => T): Promise<T> {
    const db = await openClientDb();
    const tx = db.transaction('app_state', 'readwrite');
    try {
      const rows = await tx.store.getAll();
      const state = new Map(rows.map(({ key, value }) => [key, value]));
      const result = change(state);
      for (const { key } of rows)
        if (!state.has(key)) await tx.store.delete(key);
      for (const [key, value] of state) await tx.store.put({ key, value });
      await tx.done;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        /* Already aborted. */
      }
      await tx.done.catch(() => undefined);
      throw error;
    }
  }

  async get<T>(key: string): Promise<T | undefined> {
    return (await (await openClientDb()).get('app_state', key))?.value as
      | T
      | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    await (await openClientDb()).put('app_state', { key, value });
  }

  async remove(key: string): Promise<void> {
    await (await openClientDb()).delete('app_state', key);
  }
}
