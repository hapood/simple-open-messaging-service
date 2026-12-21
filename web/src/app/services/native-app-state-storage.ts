import type { AppStateKeyValueStorage } from './app-state-storage';
import { tauriInvoke } from './platform/internal/native-ipc';

/** Key/value IPC only. Rust rejects writes to lifecycle and domain-owned keys;
 * there is no renderer-side native snapshot or map transaction implementation. */
export class NativeAppStateStorage implements AppStateKeyValueStorage {
  async get<T>(key: string): Promise<T | undefined> {
    return (
      (await tauriInvoke<T | null>('native_db_get_app_state', { key })) ??
      undefined
    );
  }

  async set<T>(key: string, value: T): Promise<void> {
    await tauriInvoke('native_db_put_app_state', { key, value });
  }

  async remove(key: string): Promise<void> {
    await tauriInvoke('native_db_delete_app_state', { key });
  }
}
