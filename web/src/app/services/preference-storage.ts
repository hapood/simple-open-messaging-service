import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from 'idb';

interface SettingRecord {
  key: string;
  value: unknown;
  updatedAt: number;
}

interface AppStateRecord {
  key: string;
  value: unknown;
}

interface ClientStorageSchema extends DBSchema {
  settings: { key: string; value: SettingRecord };
  app_state: { key: string; value: AppStateRecord };
}

const DB_NAME = 'soms-client-preferences';
const DB_VERSION = 2;

let sharedDbPromise: Promise<IDBPDatabase<ClientStorageSchema>> | null = null;

export function openClientDb(): Promise<IDBPDatabase<ClientStorageSchema>> {
  if (sharedDbPromise) return sharedDbPromise;
  sharedDbPromise = openClientDbAttempt(true).catch((error: unknown) => {
    sharedDbPromise = null;
    throw error;
  });
  return sharedDbPromise;
}

/** A failed open deletes the database and retries once. The retry reports its own error. */
function openClientDbAttempt(
  allowReset: boolean,
): Promise<IDBPDatabase<ClientStorageSchema>> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  let unsupportedFormat = false;
  return openDB<ClientStorageSchema>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion, _newVersion, tx) {
      if (oldVersion !== 0) {
        unsupportedFormat = true;
        // idb also rejects tx.done when the upgrade aborts; consume that promise
        // while the open request reports the unsupported format to the caller.
        void tx.done.catch(() => undefined);
        tx.abort();
        return;
      }
      db.createObjectStore('settings', { keyPath: 'key' });
      db.createObjectStore('app_state', { keyPath: 'key' });
      tx.objectStore('app_state').put({ key: 'schemaVersion', value: 1 });
    },
  })
    .then(async (db) => {
      try {
        if (
          db.objectStoreNames.length !== 2 ||
          !db.objectStoreNames.contains('settings') ||
          !db.objectStoreNames.contains('app_state')
        )
          throw new Error('Unsupported client preferences format');
        const tx = db.transaction(['settings', 'app_state'], 'readonly');
        const validKeys =
          tx.objectStore('settings').keyPath === 'key' &&
          tx.objectStore('app_state').keyPath === 'key';
        const version = await tx.objectStore('app_state').get('schemaVersion');
        await tx.done;
        if (!validKeys || version?.value !== 1)
          throw new Error('Unsupported client preferences format');
        return db;
      } catch (error) {
        db.close();
        throw error;
      }
    })
    .catch(async (error: unknown) => {
      const formatError =
        unsupportedFormat ||
        (error instanceof DOMException && error.name === 'VersionError') ||
        (error instanceof Error &&
          error.message === 'Unsupported client preferences format');
      if (!allowReset || !formatError) throw error;
      await deleteDB(DB_NAME);
      return openClientDbAttempt(false);
    });
}

/**
 * Persistence API for user settings. Browser/PWA writes IndexedDB `settings`;
 * Tauri writes the shared native SQLite `settings` table.
 */
export abstract class PreferenceStorage {
  async get<T>(key: string): Promise<T | undefined> {
    try {
      return await this.getStrict<T>(key);
    } catch {
      return undefined;
    }
  }

  abstract getStrict<T>(key: string): Promise<T | undefined>;
  abstract set<T>(key: string, value: T): Promise<void>;
  abstract remove(key: string): Promise<void>;
  abstract close(): Promise<void>;
}

/** Browser persistence is also used explicitly by browser workers. */
export class BrowserPreferenceStorage extends PreferenceStorage {
  async getStrict<T>(key: string): Promise<T | undefined> {
    return (await (await openClientDb()).get('settings', key))?.value as
      | T
      | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    await (
      await openClientDb()
    ).put('settings', {
      key,
      value,
      updatedAt: Date.now(),
    });
  }

  async remove(key: string): Promise<void> {
    await (await openClientDb()).delete('settings', key);
  }

  async close(): Promise<void> {
    const db = sharedDbPromise;
    sharedDbPromise = null;
    if (db) (await db).close();
  }
}
