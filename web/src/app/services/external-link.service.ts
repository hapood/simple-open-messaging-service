import { Injectable } from '@angular/core';
import type { DialogService } from './dialog.service';
import { PopupType } from './dialog-contracts';
import { AppIconType } from '../components/icon/model';
import { injectPlatform } from './platform-bridge';

/** Navigation policy is separate from the wire format: arbitrary URI schemes can be shown in messages. */
export function externalLinkPolicy(url: string): 'open' | 'confirm' | 'block' {
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:[^\s\u0000-\u001f\u007f-\u009f]+$/.test(url))
    return 'block';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'block';
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    return 'open';
  // These schemes execute content or access local resources rather than invoking an external handler.
  if (
    ['javascript:', 'data:', 'blob:', 'file:', 'about:', 'content:'].includes(
      parsed.protocol,
    )
  )
    return 'block';
  return 'confirm';
}

@Injectable({ providedIn: 'root' })
export class ExternalLinkService {
  private readonly platform = injectPlatform();
  async open(url: string, dialogs: DialogService): Promise<void> {
    const policy = externalLinkPolicy(url);
    if (policy === 'block') return;
    if (policy === 'open') {
      await this.platform.openExternalUrl(url);
      return;
    }
    // The caller supplies its page/Chatbox owner; no root injector lookup and no
    // asynchronous gap before the confirmation is admitted into that owner.
    dialogs.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.OPEN_IN_NEW,
        titleKey: 'linkCard.externalSchemeTitle',
        messageKey: 'linkCard.externalSchemePrompt',
        messageParams: { scheme: new URL(url).protocol.slice(0, -1), url },
        confirmKey: 'linkCard.open',
        secondaryKey: 'common.cancel',
        danger: false,
      },
      (result) => {
        if (result?.action === 'confirm')
          void this.platform.openExternalUrl(url).catch((error) =>
            console.error('[external-link] Failed to open URL', error),
          );
      },
    );
  }
}
