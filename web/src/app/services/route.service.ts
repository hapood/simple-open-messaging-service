import { computed, effect, inject, Injectable, Type } from '@angular/core';
import { Router } from '@angular/router';
import { Subject } from 'rxjs';
import { AvatarEditorComponent } from '../components/avatar-editor/avatar-editor.component';
import { FriendRequestsComponent } from '../components/friend-requests/friend-requests.component';
import { FriendInviteDialogComponent } from '../components/friend-invite-dialog/friend-invite-dialog.component';
import { NewGroupComponent } from '../components/new-group/new-group.component';
import { EditProfileComponent } from '../components/edit-profile/edit-profile.component';
import { ConfirmDialogComponent } from '../components/confirm-dialog/confirm-dialog.component';
import { ClientIncompatibleDialogComponent } from '../components/client-incompatible-dialog/client-incompatible-dialog.component';
import { SettingsDialogComponent } from '../components/settings/settings-dialog.component';
import { SettingsComponent } from '../components/settings/settings.component';
import { DownloadDetailDialogComponent } from '../components/download-detail-dialog/download-detail-dialog.component';
import { UploadDetailDialogComponent } from '../components/upload-detail-dialog/upload-detail-dialog.component';
import {
  ForwardDialogComponent,
  type ForwardDialogKind,
  type ForwardDialogResult,
} from '../components/forward-dialog/forward-dialog.component';
import type {
  ForwardMessageItem,
  ForwardRecordKind,
} from '../components/forward-message-card/forward-message-card.component';
import type { SettingsCategoryId } from '../components/settings/settings-categories';
import { AppIconType } from '../components/icon/model';
import {
  DialogDesktopSize,
  DialogDesktopHeight,
  DialogPresentation,
  NavStateMachineService,
} from './nav-state.service';
import { LayoutService } from './layout.service';
import { ForwardDetailComponent } from '../components/forward-detail/forward-detail.component';
import { LinkOriginalDialogComponent } from '../components/link-original-dialog/link-original-dialog.component';
import {
  LinkCardGenerationDialogComponent,
  type LinkCardGenerationDialogResult,
  type LinkCardGenerationMode,
} from '../components/link-card-generation-dialog/link-card-generation-dialog.component';
import type { ContactCardPreview, InviteSubject, User } from './model';
import {
  ContactIdentityDialogComponent,
  type ContactIdentityDialogData,
} from '../components/contact-identity-dialog/contact-identity-dialog.component';
import { ContactPickerDialogComponent } from '../components/contact-picker-dialog/contact-picker-dialog.component';
import { GroupAnnouncementComponent } from '../components/group-announcement/group-announcement.component';

export enum RoutePage {
  HOME,
  AUTH_LOGIN,
  AUTH_REGISTER,
  AUTH_SET_PASSWORD,
  CONFIG,
}

/**
 * Transient dialogs only. The dialogs are entries on {@link NavStateMachineService.paneStack} (kind
 * `'dialog'`); this service is the typed façade over them (component resolution, input/result contracts,
 * the {@link DlgRef} handle). `dlgList` is a computed view of the dialog entries that RootPopup renders.
 * The auth-page `navigate`/`redirect` helpers stay (those are page-level router routes, not app-nav).
 */
export enum PopupType {
  FRIEND_REQUESTS,
  FRIEND_INVITE,
  NEW_GROUP,
  EDIT_PROFILE,
  AVATAR_EDITOR,
  CONFIRM,
  CLIENT_INCOMPATIBLE,
  UPLOAD_DETAIL,
  DOWNLOAD_DETAIL,
  FORWARD,
  FORWARD_DETAIL,
  LINK_ORIGINAL,
  LINK_CARD_GENERATION,
  CONTACT_IDENTITY,
  CONTACT_PICKER,
  GROUP_ANNOUNCEMENT,
}

// Resolve components when a dialog is opened, after the ES module graph has finished
// initializing. Several dialog components inject RouteService themselves; eagerly reading
// their bindings here can otherwise capture `undefined` from that circular dependency and
// make NgComponentOutlet fail while looking up the component definition (`ɵcmp`).
const componentDict: Record<PopupType, () => Type<unknown>> = {
  [PopupType.FRIEND_REQUESTS]: () => FriendRequestsComponent,
  [PopupType.FRIEND_INVITE]: () => FriendInviteDialogComponent,
  [PopupType.NEW_GROUP]: () => NewGroupComponent,
  [PopupType.EDIT_PROFILE]: () => EditProfileComponent,
  [PopupType.AVATAR_EDITOR]: () => AvatarEditorComponent,
  [PopupType.CONFIRM]: () => ConfirmDialogComponent,
  [PopupType.CLIENT_INCOMPATIBLE]: () => ClientIncompatibleDialogComponent,
  [PopupType.UPLOAD_DETAIL]: () => UploadDetailDialogComponent,
  [PopupType.DOWNLOAD_DETAIL]: () => DownloadDetailDialogComponent,
  [PopupType.FORWARD]: () => ForwardDialogComponent,
  [PopupType.FORWARD_DETAIL]: () => ForwardDetailComponent,
  [PopupType.LINK_ORIGINAL]: () => LinkOriginalDialogComponent,
  [PopupType.LINK_CARD_GENERATION]: () => LinkCardGenerationDialogComponent,
  [PopupType.CONTACT_IDENTITY]: () => ContactIdentityDialogComponent,
  [PopupType.CONTACT_PICKER]: () => ContactPickerDialogComponent,
  [PopupType.GROUP_ANNOUNCEMENT]: () => GroupAnnouncementComponent,
};

const presentationDict: Record<PopupType, DialogPresentation> = {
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
  [PopupType.FORWARD_DETAIL]: 'viewer',
  [PopupType.LINK_ORIGINAL]: 'modal',
  [PopupType.LINK_CARD_GENERATION]: 'chatbox',
  [PopupType.CONTACT_IDENTITY]: 'chatbox',
  [PopupType.CONTACT_PICKER]: 'modal',
  [PopupType.GROUP_ANNOUNCEMENT]: 'chatbox',
};

const disableCloseDict: Partial<Record<PopupType, boolean>> = {
  [PopupType.GROUP_ANNOUNCEMENT]: true,
};

// per-popup input contracts — what each dialog's input() fields accept
export type ConfirmDialogResult =
  | { action: 'confirm'; checked: boolean }
  | { action: 'secondary' };

export interface PopupInput {
  [PopupType.FRIEND_REQUESTS]: {
    subject?: Subject<any>;
    initialTab?: 'add' | 'pending';
    initialUser?: InviteSubject;
    initialAddress?: { account: string; domain: string; publicKey: string };
  };
  [PopupType.FRIEND_INVITE]: { user: InviteSubject; standalone: true };
  [PopupType.NEW_GROUP]: undefined;
  [PopupType.EDIT_PROFILE]: undefined;
  [PopupType.AVATAR_EDITOR]: { file: File };
  /** Generic confirm dialog. `messageKey` is required; the rest are optional presentation knobs. */
  [PopupType.CONFIRM]: {
    titleKey?: string;
    messageKey: string;
    messageParams?: Record<string, unknown>;
    confirmKey?: string;
    cancelKey?: string;
    danger?: boolean;
    icon?: AppIconType;
    checkboxKey?: string;
    checkedConfirmKey?: string;
    checkedDanger?: boolean;
  };
  /** Once-per-launch shell↔backend incompatibility notice. `serverVersion` is interpolated into the copy. */
  [PopupType.CLIENT_INCOMPATIBLE]: { serverVersion: string };
  [PopupType.DOWNLOAD_DETAIL]: Record<string, never>;
  [PopupType.UPLOAD_DETAIL]: { threadId: number; messageActions: { cancel(cid: string): Promise<void>; retry(cid: string): Promise<void> } };
  [PopupType.FORWARD]: {
    messages?: readonly ForwardMessageItem[];
    recordKind?: ForwardRecordKind;
    kind?: ForwardDialogKind;
    sharedText?: string;
  };
  [PopupType.FORWARD_DETAIL]: { bundleId: string };
  [PopupType.LINK_ORIGINAL]: { text: string; url: string };
  [PopupType.LINK_CARD_GENERATION]: {
    generationId: string;
    mode: LinkCardGenerationMode;
    originalText: string;
  };
  [PopupType.CONTACT_IDENTITY]: { identity: ContactIdentityDialogData };
  [PopupType.CONTACT_PICKER]: undefined;
  [PopupType.GROUP_ANNOUNCEMENT]: {
    threadId: number;
    feedId: string;
    text: string;
    createdAt: number;
    originCreatedAt: number | null;
  };
}

// per-popup result contracts — what a dialog passes back to its opener via closeDlg()
export interface PopupResult {
  [PopupType.FRIEND_REQUESTS]:
    | {
        account: string;
        domain: string;
        status: 'OUTGOING_PENDING' | 'FRIEND';
      }
    | undefined;
  [PopupType.FRIEND_INVITE]:
    | {
        account: string;
        domain: string;
        status: 'OUTGOING_PENDING' | 'FRIEND';
      }
    | undefined;
  [PopupType.NEW_GROUP]: { groupId: number };
  [PopupType.EDIT_PROFILE]: boolean;
  // cropped File on Save; undefined on Cancel/back.
  [PopupType.AVATAR_EDITOR]: { file: File } | undefined;
  // Explicit choices use one object contract; dismissal has no result.
  [PopupType.CONFIRM]: ConfirmDialogResult | undefined;
  // acknowledge-only — no meaningful result (undefined on dismiss).
  [PopupType.CLIENT_INCOMPATIBLE]: undefined;
  [PopupType.UPLOAD_DETAIL]: undefined;
  [PopupType.DOWNLOAD_DETAIL]: undefined;
  [PopupType.FORWARD]: ForwardDialogResult | undefined;
  [PopupType.FORWARD_DETAIL]: undefined;
  [PopupType.LINK_ORIGINAL]: undefined;
  [PopupType.LINK_CARD_GENERATION]: LinkCardGenerationDialogResult | undefined;
  [PopupType.CONTACT_IDENTITY]: undefined;
  [PopupType.GROUP_ANNOUNCEMENT]: undefined;
  [PopupType.CONTACT_PICKER]: ContactCardPreview | undefined;
}

export interface DlgInfo {
  id: number;
  component: Type<unknown>;
  inputs?: Record<string, unknown>;
  presentation: DialogPresentation;
  desktopSize: DialogDesktopSize;
  desktopHeight: DialogDesktopHeight;
  scopeThreadId?: number;
  disableClose?: boolean;
}

export interface PopupOptions {
  scopeThreadId?: number;
  disableClose?: boolean;
}

/**
 * Opaque handle to an open dialog, returned by {@link RouteService.popupDlg}. Pass it to
 * {@link RouteService.closeDialogAndAbove} to close that specific dialog (and its nested descendants)
 * from outside the dialog itself — e.g. when an event invalidates the conversation it was opened from.
 */
export interface DlgRef {
  /** Matches the nav state machine pane entry id. */
  readonly id: number;
}

@Injectable({
  providedIn: 'root',
})
export class RouteService {
  private readonly nav = inject(NavStateMachineService);
  private readonly layout = inject(LayoutService);

  constructor(private router: Router) {
    // Settings is the one routed surface whose information architecture changes at the adaptive
    // breakpoint. Keep an already-open surface responsive to rotation/window resizing instead of only
    // sampling the layout when it was opened.
    effect(() => {
      const compact = this.layout.mode() === 'compact';
      const stack = this.nav.paneStack();
      const index = stack.findIndex(
        (entry) =>
          entry.kind === 'dialog' &&
          (entry.component === SettingsComponent ||
            entry.component === SettingsDialogComponent),
      );
      if (index < 0) return;
      const current = stack[index];
      const desired = compact ? SettingsComponent : SettingsDialogComponent;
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
      disableClose: p.disableClose ?? false,
    })),
  );

  getPageRoute(page: RoutePage, params?: any) {
    let commands: string[] | undefined;
    switch (page) {
      case RoutePage.HOME:
        commands = [''];
        break;
      case RoutePage.AUTH_LOGIN:
        commands = ['auth/login'];
        break;
      case RoutePage.AUTH_REGISTER:
        commands = ['auth/register'];
        break;
      case RoutePage.AUTH_SET_PASSWORD:
        commands = ['auth/set-password'];
        break;
      case RoutePage.CONFIG:
        commands = ['config'];
        break;
      default:
    }
    return commands;
  }

  navigate(page: RoutePage, params?: any) {
    const commands = this.getPageRoute(page, params);
    if (commands) {
      this.router.navigate(commands);
    } else {
      console.error(`no page to navigate [${page}]`);
    }
  }

  redirect(page: RoutePage, params?: any) {
    const commands = this.getPageRoute(page, params);
    if (commands) {
      this.router.navigate(commands, { replaceUrl: true });
    } else {
      console.error(`no page to redirect [${page}]`);
    }
  }

  /** Push a dialog onto the nav pane stack; returns a {@link DlgRef} for targeted close. The dialog's
   *  `onResult` is delivered the close result (or `undefined` on cancel / back / scope-clear). */
  popupDlg<K extends PopupType>(
    popupType: K,
    inputs?: PopupInput[K],
    onResult?: (result: PopupResult[K]) => void,
    options?: PopupOptions,
  ): DlgRef {
    const component = componentDict[popupType]();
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
      disableClose:
        options?.disableClose ?? disableCloseDict[popupType] ?? false,
    });
    return { id };
  }

  /** Open the account-wide download panel unless it is already open on the dialog stack. */
  openDownloads(): DlgRef | undefined {
    const existing = this.nav
      .dialogs()
      .find((entry) => entry.component === DownloadDetailDialogComponent);
    if (existing) return { id: existing.id };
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
        component: SettingsComponent,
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
      component: SettingsDialogComponent,
      presentation: 'page',
      desktopSize: 'wide',
      desktopHeight: 'workspace',
      inputs: initialCategoryId ? { initialCategoryId } : undefined,
    });
    return { id };
  }

  /**
   * Close the topmost dialog (a dialog closing itself), delivering `result`. Finds the topmost `dialog`
   * entry on the pane stack (search/overlay panes, if any, sit above dialogs and are left alone).
   */
  closeDlg(result?: unknown): void {
    const stack = this.nav.paneStack();
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].kind === 'dialog') {
        this.nav.closePane(stack[i].id, result);
        return;
      }
    }
  }

  /**
   * Close a specific dialog (by ref) together with every pane stacked above it — its nested descendants.
   * For events that invalidate a whole scope: e.g. the chat a profile/info popup hangs off of is deleted, so
   *  the children (scoped to that chat) must close with it; or an external SSE removal drops the thread while
   *  its chat popup is open. `result` is delivered to the target dialog's onResult; descendants close with
   *  undefined.
   */
  closeDialogAndAbove(ref: DlgRef, result?: unknown): void {
    this.nav.closePane(ref.id, result);
  }
}
