import { Injectable, inject } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { injectPlatform } from '../../services/platform-bridge';
import { ToastService } from '../../services/toast.service';
import {
  canCopyMessage,
  messageCopyBody,
  selectedMessagesCopyText,
} from './message-copy';
import type { SourceMessage } from './source-message';

export function messageCopyLabels(i18n: TranslocoService) {
    return {
      photo: i18n.translate('chat.preview.photo'),
      video: i18n.translate('chat.preview.video'),
      voice: i18n.translate('chat.preview.voice'),
      file: i18n.translate('chat.preview.file'),
      call: i18n.translate('forward.call'),
      system: i18n.translate('chat.preview.system'),
      forward: i18n.translate('forward.chatHistory'),
    };
  }

@Injectable({ providedIn: 'root' })
export class MessageClipboard {
  private readonly platform = injectPlatform();
  private readonly toast = inject(ToastService);
  private readonly i18n = inject(TranslocoService);

  single(message: SourceMessage): string {
    return canCopyMessage(message) && message.content
      ? messageCopyBody(message, messageCopyLabels(this.i18n))
      : '';
  }

  async copySelection(
    read: () => Promise<readonly SourceMessage[]>,
    current: () => boolean,
  ): Promise<boolean> {
    try {
      const messages = await read();
      if (!current()) return false;
      const text = selectedMessagesCopyText(
        messages,
        messageCopyLabels(this.i18n),
        (message) => message.creator.account,
      );
      return this.write(text, messages.length, current);
    } catch {
      if (current())
        this.toast.warn(this.i18n.translate('chat.selection.copyFailed'));
      return false;
    }
  }

  async write(
    text: string,
    count: number,
    current: () => boolean,
  ): Promise<boolean> {
    if (!current() || !text) return false;
    try {
      await this.platform.clipboard.writeText(text);
    } catch {
      if (current())
        this.toast.warn(this.i18n.translate('chat.selection.copyFailed'));
      return false;
    }
    if (!current()) return false;
    this.toast.info(this.i18n.translate('chat.selection.copied', { count }));
    return true;
  }
}
