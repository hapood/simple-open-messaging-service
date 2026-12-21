import { PreferenceStorage } from './preference-storage';
import { tauriInvoke } from './platform/internal/native-ipc';

/** Rust owns the native database connection and settings persistence. */
export class NativePreferenceStorage extends PreferenceStorage {
  async getStrict<T>(key: string): Promise<T | undefined> {
    return (await tauriInvoke<T | null>('native_db_get_preference', { key })) ?? undefined;
  }
  async set<T>(key: string, value: T): Promise<void> {
    await tauriInvoke('native_db_put_preference', { key, value });
  }
  async remove(key: string): Promise<void> {
    await tauriInvoke('native_db_delete_preference', { key });
  }
  // No renderer-owned connection exists to close; Rust controls its database lifetime.
  async close(): Promise<void> {}
}
