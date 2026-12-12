import type { Type } from '@angular/core';
import type { Subject } from 'rxjs';
import type { ContactIdentityDialogData } from '../components/contact-identity-dialog/contact-identity-dialog.component';
import type {
  ForwardDialogKind,
  ForwardDialogResult,
} from '../components/forward-dialog/forward-dialog.component';
import type {
  ForwardMessageItem,
  ForwardRecordKind,
} from '../components/forward-message-card/forward-message-card.component';
import type { AppIconType } from '../components/icon/model';
import type {
  LinkCardGenerationDialogResult,
  LinkCardGenerationMode,
} from '../components/link-card-generation-dialog/link-card-generation-dialog.component';
import type { ContactCardPreview, InviteSubject } from './model';
import type {
  DialogDesktopHeight,
  DialogDesktopSize,
  DialogPresentation,
} from './nav-state.service';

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
  LINK_ORIGINAL,
  LINK_CARD_GENERATION,
  CONTACT_IDENTITY,
  CONTACT_PICKER,
  GROUP_ANNOUNCEMENT,
  GROUP_INFO,
  PEER_PROFILE,
  GROUP_MEMBERS,
  GROUP_JOIN_REQUESTS,
}

// per-popup input contracts — what each dialog's input() fields accept
export type ConfirmDialogResult =
  | { action: 'confirm'; checked: boolean }
  | { action: 'secondary' };

export interface PopupInput {
  [PopupType.GROUP_INFO]: undefined;
  [PopupType.GROUP_MEMBERS]: { memberManagerMode: true };
  [PopupType.PEER_PROFILE]: undefined;
  [PopupType.GROUP_JOIN_REQUESTS]: {
    threadId: number;
    initialTab?: 'invitations' | 'applications';
  };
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
    requireChoice?: boolean;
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
  [PopupType.UPLOAD_DETAIL]: {
    threadId: number;
    messageActions: {
      cancel(cid: string): Promise<void>;
      retry(cid: string): Promise<void>;
    };
  };
  [PopupType.FORWARD]: {
    sourceMessages?: readonly { readonly threadId: number; readonly seq: number }[];
    messages?: readonly ForwardMessageItem[];
    recordKind?: ForwardRecordKind;
    kind?: ForwardDialogKind;
    sharedText?: string;
  };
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

// per-popup result contracts — what a dialog passes back to its opener via its injected DialogRef
export interface PopupResult {
  [PopupType.GROUP_INFO]: undefined;
  [PopupType.GROUP_MEMBERS]: undefined;
  [PopupType.PEER_PROFILE]: undefined;
  [PopupType.GROUP_JOIN_REQUESTS]: undefined;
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
}

export interface PopupOptions {
  scopeThreadId?: number;
}

/**
 * Opaque handle to an open dialog, returned by {@link DialogService.popupDlg}. Call close to close that dialog (and its nested descendants)
 * from outside the dialog itself — e.g. when an event invalidates the conversation it was opened from.
 */
export interface DlgRef {
  readonly close: (result?: unknown) => void;
  /** Matches the nav state machine pane entry id. */
  readonly id: number;
}
