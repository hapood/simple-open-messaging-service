/** Installation key/value persistence. This contract does not grant lifecycle
 * transaction access; native lifecycle mutations remain owned by Rust. */
export interface AppStateKeyValueStorage {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  remove(key: string): Promise<void>;
}
