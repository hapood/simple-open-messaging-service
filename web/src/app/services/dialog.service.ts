import { inject, Injectable } from '@angular/core';
import type { SettingsCategoryId } from '../components/settings/settings-categories';
import { DIALOG_COMPONENTS } from './dialog-components';
import { PopupType, type PopupInput, type PopupResult } from './dialog-contracts';
import type { DialogRef } from './dialog-lifecycle';
import { PanelDialogController } from './panel-dialog.service';
import { GlobalDialogController } from './dialog-controller';

@Injectable({ providedIn: 'root' })
export class DialogService {
  private readonly components = inject(DIALOG_COMPONENTS);
  private readonly panel = inject(PanelDialogController, { optional: true });
  private readonly pageDialogs = inject(GlobalDialogController, { optional: true });

  private get global(): GlobalDialogController {
    // TODO: Root-owned notification/startup callers must hand off to a live page.
    // Never manufacture a cross-page dialog stack when no page owns the request.
    if (!this.pageDialogs) throw new Error('A page dialog owner is required');
    return this.pageDialogs;
  }

  /** Open on the injected Chatbox, otherwise on the injected page owner.
   * No application-global stack or cross-page fallback exists. */
  popupDlg<K extends PopupType>(
    popupType: K,
    inputs?: PopupInput[K],
    onResult?: (result: PopupResult[K]) => void,
  ): DialogRef {
    // These capabilities belong to the opening Chatbox, never to the global stack.
    if (!this.panel && (
      popupType === PopupType.GROUP_INFO ||
      popupType === PopupType.GROUP_MEMBERS ||
      popupType === PopupType.PEER_PROFILE ||
      popupType === PopupType.GROUP_JOIN_REQUESTS
    )) {
      throw new Error('This dialog requires a Chatbox owner');
    }
    const entry = {
      component: this.components.popups[popupType](),
      inputs: inputs as Record<string, unknown> | undefined,
      onResult: onResult as ((result: unknown) => void) | undefined,
    };
    return this.panel
      ? this.panel.openEntry(entry)
      : this.global.openEntry(entry);
  }

  /** A local request must never silently fall back to the global stack.
   * TODO: Workspace composer/navigation callers must dispatch through the actual
   * Chatbox ref rather than use a root service or resolve an owner by thread ID. */
  popupLocalDlg<K extends PopupType>(
    popupType: K,
    inputs?: PopupInput[K],
    onResult?: (result: PopupResult[K]) => void,
  ): DialogRef {
    if (!this.panel) throw new Error('An explicit Chatbox dialog owner is required');
    return this.popupDlg(popupType, inputs, onResult);
  }

  openDownloads(): DialogRef {
    const existing = (this.panel ?? this.global).entries().find(
      entry => entry.component === this.components.popups[PopupType.DOWNLOAD_DETAIL](),
    );
    if (existing) return existing.ref;
    return this.popupDlg(PopupType.DOWNLOAD_DETAIL, {});
  }

  openFriendRequests(initialTab: 'add' | 'pending'): DialogRef {
    return this.popupDlg(PopupType.FRIEND_REQUESTS, { initialTab });
  }

  openProfile(): void {
    this.popupDlg(PopupType.EDIT_PROFILE);
  }

  /** Business inputs only; Settings owns layout and internal navigation. */
  openSettings(initialCategoryId?: SettingsCategoryId): DialogRef {
    return this.global.openEntry({
      component: this.components.settingsDialog,
      inputs: initialCategoryId ? { initialCategoryId } : undefined,
    });
  }
}
