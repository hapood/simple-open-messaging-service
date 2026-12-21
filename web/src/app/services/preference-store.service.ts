import { inject, Injectable } from '@angular/core';
import { PreferenceStorage } from './preference-storage';
import { PLATFORM_PROVIDERS } from './platform/platform-providers';

/** Angular facade captures the selected persistence owner. */
@Injectable({ providedIn: 'root' })
export class PreferenceStore extends PreferenceStorage {
  private readonly storage = inject(PLATFORM_PROVIDERS).preferenceStorage();
  getStrict<T>(key: string): Promise<T | undefined> { return this.storage.getStrict<T>(key); }
  set<T>(key: string, value: T): Promise<void> { return this.storage.set(key, value); }
  remove(key: string): Promise<void> { return this.storage.remove(key); }
  close(): Promise<void> { return this.storage.close(); }
}
