import { computed, effect, inject, Injectable, type Type } from '@angular/core';
import type { SettingsCategoryId } from '../components/settings/settings-categories';
import { DIALOG_COMPONENTS } from './dialog-components';
import {
  PopupType,
  type DlgInfo,
  type DlgRef,
  type PopupInput,
  type PopupOptions,
  type PopupResult,
} from './dialog-contracts';
import { LayoutService } from './layout.service';
import {
  NavStateMachineService,
  type DialogPresentation,
} from './nav-state.service';
import {
  PanelDialogController,
  PanelDialogRegistry,
} from './panel-dialog.service';

const presentationDict: Record<PopupType, DialogPresentation> = {
  [PopupType.GROUP_INFO]: 'right',
  [PopupType.GROUP_MEMBERS]: 'right',
  [PopupType.PEER_PROFILE]: 'right',
  [PopupType.GROUP_JOIN_REQUESTS]: 'right',
  [PopupType.FRIEND_REQUESTS]: 'page',
  [PopupType.FRIEND_INVITE]: 'modal',
  [PopupType.NEW_GROUP]: 'page',
  [PopupType.EDIT_PROFILE]: 'page',
  [PopupType.AVATAR_EDITOR]: 'viewer',
  [PopupType.CONFIRM]: 'modal',
  [PopupType.CLIENT_INCOMPATIBLE]: 'modal',
  [PopupType.UPLOAD_DETAIL]: 'page',
  [PopupType.DOWNLOAD_DETAIL]: 'page',
  [PopupType.FORWARD]: 'page',
  [PopupType.LINK_ORIGINAL]: 'modal',
  [PopupType.LINK_CARD_GENERATION]: 'chatbox',
  [PopupType.CONTACT_IDENTITY]: 'chatbox',
  [PopupType.CONTACT_PICKER]: 'modal',
  [PopupType.GROUP_ANNOUNCEMENT]: 'chatbox',
};

@Injectable({
  providedIn: 'root',
})
export class DialogService {
  private readonly components = inject(DIALOG_COMPONENTS);
  private readonly panel = inject(PanelDialogController, { optional: true });
  private readonly panelRegistry = inject(PanelDialogRegistry);
  private readonly nav = inject(NavStateMachineService);
  private readonly layout = inject(LayoutService);

  constructor() {
    // Settings is the account dialog whose information architecture changes at the adaptive
    // breakpoint. Keep an already-open surface responsive to rotation/window resizing instead of only
    // sampling the layout when it was opened.
    effect(() => {
      const compact = this.layout.mode() === 'compact';
      const stack = this.nav.paneStack();
      const index = stack.findIndex(
        (entry) =>
          entry.kind === 'dialog' &&
          (entry.component === this.components.settings ||
            entry.component === this.components.settingsDialog),
      );
      if (index < 0) return;
      const current = stack[index];
      const desired = compact
        ? this.components.settings
        : this.components.settingsDialog;
      if (current.component === desired) return;
      if (compact) this.nav.clearSettingsCategories();
      const next = [...stack];
      next[index] = {
        ...current,
        component: desired,
        desktopSize: compact ? 'standard' : 'wide',
        desktopHeight: compact ? 'content' : 'workspace',
        settingsDrilldown: compact,
        inputs: compact
          ? undefined
          : this.nav.settingsCategoryTop()
            ? { initialCategoryId: this.nav.settingsCategoryTop() }
            : undefined,
      };
      this.nav.paneStack.set(next);
    });
  }

  /** The dialog stack as {@link DlgInfo}s — RootPopup renders this via @for + *ngComponentOutlet. Derived
   *  from the nav state machine's dialog pane entries. */
  readonly dlgList = computed<DlgInfo[]>(() =>
    this.nav.dialogs().map((p) => ({
      id: p.id,
      component: p.component as Type<unknown>,
      inputs: p.inputs,
      presentation: p.presentation ?? 'page',
      desktopSize: p.desktopSize ?? 'standard',
      desktopHeight: p.desktopHeight ?? 'content',
      scopeThreadId: p.scopeThreadId,
    })),
  );

  /** Push a dialog onto the nav pane stack; returns a {@link DlgRef} for targeted close. The dialog's
   *  `onResult` is delivered the close result (or `undefined` on dismissal; owner destruction drops callbacks). */
  popupDlg<K extends PopupType>(
    popupType: K,
    inputs?: PopupInput[K],
    onResult?: (result: PopupResult[K]) => void,
    options?: PopupOptions,
  ): DlgRef {
    const component = this.components.popups[popupType]();
    const owner =
      this.panel ??
      (options?.scopeThreadId !== undefined
        ? this.panelRegistry.find(options.scopeThreadId)
        : undefined);
    if (
      !owner &&
      (options?.scopeThreadId !== undefined ||
        presentationDict[popupType] === 'right')
    )
      throw new Error('A mounted panel owner is required for scoped dialogs');
    if (owner) {
      const id = owner.open(
        {
          component,
          inputs: inputs as Record<string, unknown> | undefined,
          presentation: presentationDict[popupType],
          desktopSize: 'standard',
          desktopHeight: 'content',
          scopeThreadId: options?.scopeThreadId,
        },
        onResult as ((result: unknown) => void) | undefined,
      );
      return { id, close: (result) => owner.close(id, result) };
    }
    const id = this.nav.pushPane({
      kind: 'dialog',
      component,
      inputs: inputs as Record<string, unknown> | undefined,
      onResult: onResult as ((result: unknown) => void) | undefined,
      presentation: presentationDict[popupType],
      desktopSize: popupType === PopupType.FORWARD ? 'wide' : 'standard',
      desktopHeight:
        popupType === PopupType.FRIEND_REQUESTS ||
        popupType === PopupType.UPLOAD_DETAIL ||
        popupType === PopupType.DOWNLOAD_DETAIL
          ? 'workspace'
          : 'content',
      scopeThreadId: options?.scopeThreadId,
    });
    return { id, close: (result) => this.nav.closePane(id, result) };
  }

  /** Open the account-wide download panel unless it is already open on the dialog stack. */
  openDownloads(): DlgRef {
    const existing = this.nav
      .dialogs()
      .find(
        (entry) =>
          entry.component ===
          this.components.popups[PopupType.DOWNLOAD_DETAIL](),
      );
    if (existing) {
      const id = existing.id;
      return { id, close: (result) => this.nav.closePane(id, result) };
    }
    return this.popupDlg(PopupType.DOWNLOAD_DETAIL, {});
  }

  /** Shared entry for header, rail and notification taps; the component owns loading/read state. */
  openFriendRequests(initialTab: 'add' | 'pending'): DlgRef {
    return this.popupDlg(PopupType.FRIEND_REQUESTS, { initialTab });
  }

  /** Open the current user's profile editor as a shared page dialog on every layout. */
  openProfile(): void {
    this.popupDlg(PopupType.EDIT_PROFILE);
  }

  /**
   * Open Settings, optionally deep-linking straight to a category. Medium/expanded use the wide
   * two-column dialog; compact uses the drill-in Settings component as a full-screen page dialog over the
   * still-mounted Chats surface.
   */
  openSettings(category?: SettingsCategoryId): void {
    if (this.layout.mode() !== 'compact') {
      this.openSettingsDialog(category);
    } else {
      this.nav.clearSettingsCategories();
      this.nav.pushPane({
        kind: 'dialog',
        component: this.components.settings,
        presentation: 'page',
        desktopSize: 'standard',
        settingsDrilldown: true,
        onResult: () => this.nav.clearSettingsCategories(),
      });
      if (category) this.nav.openSettingsCategory(category);
    }
  }

  /**
   * Open Settings as a wide two-column dialog — medium/expanded only. Pushed with the `page` policy and
   * a wide desktop size, so RootPopup renders a
   * wider centered card on desktop (the default 480px is too narrow for two columns). Its bounded
   * workspace height keeps the header fixed and gives both columns a definite scroll viewport.
   * `initialCategoryId` selects the right-hand category on open (deep-link); omit it for the default
   * (first visible) selection. Back / hardware-back peels it in one step (flat mode).
   */
  openSettingsDialog(initialCategoryId?: SettingsCategoryId): DlgRef {
    const id = this.nav.pushPane({
      kind: 'dialog',
      component: this.components.settingsDialog,
      presentation: 'page',
      desktopSize: 'wide',
      desktopHeight: 'workspace',
      inputs: initialCategoryId ? { initialCategoryId } : undefined,
    });
    return { id, close: (result) => this.nav.closePane(id, result) };
  }
}
