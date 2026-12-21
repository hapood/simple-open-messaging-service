import { inject, Injectable } from '@angular/core';
import { BrowserSendFiles } from './browser-send-files.service';
import { NavStateMachineService } from './nav-state.service';
import { NativeMediaCacheService } from './native-media-cache.service';
import { ClientStorage } from './client-storage';

export interface LocalCacheStats {
  messageCount: number;
  mediaBytes: number | null;
  avatarBytes: number | null;
  temporaryUploadBytes: number;
}

/** Rebuildable chat-cache maintenance exposed through the Settings confirmation flow. */
@Injectable({ providedIn: 'root' })
export class LocalDataManagementService {
  private readonly nav = inject(NavStateMachineService);
  private readonly browserFiles = inject(BrowserSendFiles);
  private readonly webdb = inject(ClientStorage);
  private readonly media = inject(NativeMediaCacheService);

  async stats(): Promise<LocalCacheStats> {
    await this.media.refresh();
    return {
      messageCount: await this.webdb.countCachedMessages(),
      mediaBytes: this.media.available ? this.media.info().usedBytes : null,
      avatarBytes: this.media.available ? this.media.info().avatarBytes : null,
      temporaryUploadBytes: this.media.available
        ? this.media.info().temporaryUploadBytes
        : this.browserFiles.bytes(),
    };
  }

  async clearChatCache(): Promise<void> {
    // Closing every descendant destroys ChatBoxes first. The Webdb barrier then rejects new admissions,
    // waits for already-admitted operations, and replaces only the message database/table.
    this.nav.returnToThreadList();
    await this.webdb.recreateMessageCache();
    await this.media.clear();
  }
}
