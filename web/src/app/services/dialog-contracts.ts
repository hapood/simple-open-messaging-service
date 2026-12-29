import type { LogoutDecision, UnconfirmedLogout } from './session/logout-operation';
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
import type { ForwardTargets } from '../components/message-thread/forward-targets';
import type { AppIconType } from '../components/icon/model';
import type {
  LinkCardGenerationDialogResult,
  LinkCardGenerationMode,
} from '../components/link-card-generation-dialog/link-card-generation-dialog.component';
import type {
  PasteDialogInput,
  PasteDialogResult,
} from '../lib/chat-input/paste-dialog.component';
import type { ContactCardPreview, InviteSubject } from './model';

export enum PopupType {
  FRIEND_REQUESTS,
  FRIEND_INVITE,
  NEW_GROUP,
  EDIT_PROFILE,
  AVATAR_EDITOR,
  CONFIRM,
  DOWNLOAD_DELETE,
  LOGOUT_DECISION,
  LOGOUT_RETRY,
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
  PASTE_CONFIRM,
}

// per-popup input contracts — what each dialog's input() fields accept
export type ConfirmDialogResult =
  | { action: 'confirm' }
  | { action: 'secondary' };

export interface PopupInput {
  [PopupType.GROUP_INFO]: { threadId: number };
  [PopupType.GROUP_MEMBERS]: { threadId: number; memberManagerMode: true };
  [PopupType.PEER_PROFILE]: { threadId: number };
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
  [PopupType.CONFIRM]: {
    titleKey: string;
    messageKey: string;
    messageParams: Record<string, unknown>;
    confirmKey: string;
    secondaryKey: string;
    danger: boolean;
    icon: AppIconType;
  };
  [PopupType.DOWNLOAD_DELETE]: {
    titleKey: string;
    messageKey: string;
    messageParams: Record<string, unknown>;
    confirmKey: string;
    checkboxKey: string;
    checkedConfirmKey: string;
  };
  [PopupType.LOGOUT_DECISION]: { outcome: UnconfirmedLogout };
  [PopupType.LOGOUT_RETRY]: undefined;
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
    targets?: ForwardTargets;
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
  [PopupType.PASTE_CONFIRM]: PasteDialogInput;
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
  [PopupType.DOWNLOAD_DELETE]: { deleteFiles: boolean } | undefined;
  [PopupType.LOGOUT_DECISION]: LogoutDecision | undefined;
  [PopupType.LOGOUT_RETRY]: 'retry' | undefined;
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
  [PopupType.PASTE_CONFIRM]: PasteDialogResult;
}

export interface DlgInfo {
  component: Type<unknown>;
  inputs?: Record<string, unknown>;
}
