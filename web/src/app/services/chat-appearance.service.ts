import { inject, Injectable, signal } from '@angular/core';
import { PreferenceStore } from './preference-store.service';

const SHOW_SELF_AVATAR_KEY = 'soms.chat.showSelfAvatar';

/**
 * Device-local preferences. Chatbox admits changes through its render transaction;
 * only applied Entry flags may change row visibility and measured spacing.
 */
@Injectable({ providedIn: 'root' })
export class ChatAppearanceService {
  private readonly preferences = inject(PreferenceStore);
  private writeRevision = 0;
  // Default ON: most users expect to see their own avatar alongside their messages. Only a stored preference
  // (a user who explicitly turned it off) overrides this — new users and cleared-storage starts show self avatars.
  private readonly _showSelfAvatar = signal(true);

  readonly showSelfAvatar = this._showSelfAvatar.asReadonly();

  constructor() {
    void this.restore();
  }

  setShowSelfAvatar(show: boolean): void {
    this.writeRevision++;
    this._showSelfAvatar.set(show);
    void this.preferences.set(SHOW_SELF_AVATAR_KEY, show).catch(() => {});
  }

  private async restore(): Promise<void> {
    const revision = this.writeRevision;
    const show = await this.preferences.get<boolean>(SHOW_SELF_AVATAR_KEY);
    if (revision !== this.writeRevision) return;
    if (typeof show === 'boolean') this._showSelfAvatar.set(show);
  }
}
