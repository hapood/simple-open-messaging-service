import { Type } from '@angular/core';
import { AvatarEditorComponent } from '../components/avatar-editor/avatar-editor.component';
import { ClientIncompatibleDialogComponent } from '../components/client-incompatible-dialog/client-incompatible-dialog.component';
import { ConfirmDialogComponent } from '../components/confirm-dialog/confirm-dialog.component';
import { ContactIdentityDialogComponent } from '../components/contact-identity-dialog/contact-identity-dialog.component';
import { ContactPickerDialogComponent } from '../components/contact-picker-dialog/contact-picker-dialog.component';
import { DownloadDeleteDialogComponent } from '../components/download-detail-dialog/download-delete-dialog.component';
import { LogoutDecisionDialogComponent } from '../components/logout-dialog/logout-decision-dialog.component';
import { LogoutRetryDialogComponent } from '../components/logout-dialog/logout-retry-dialog.component';
import { DownloadDetailDialogComponent } from '../components/download-detail-dialog/download-detail-dialog.component';
import { EditProfileComponent } from '../components/edit-profile/edit-profile.component';
import { ForwardDialogComponent } from '../components/forward-dialog/forward-dialog.component';
import { FriendInviteDialogComponent } from '../components/friend-invite-dialog/friend-invite-dialog.component';
import { FriendRequestsComponent } from '../components/friend-requests/friend-requests.component';
import { GroupAnnouncementComponent } from '../components/group-announcement/group-announcement.component';
import { GroupInfoComponent } from '../components/group-info/group-info.component';
import { GroupJoinRequestsComponent } from '../components/group-join-requests/group-join-requests.component';
import { LinkCardGenerationDialogComponent } from '../components/link-card-generation-dialog/link-card-generation-dialog.component';
import { LinkOriginalDialogComponent } from '../components/link-original-dialog/link-original-dialog.component';
import { NewGroupComponent } from '../components/new-group/new-group.component';
import { PeerProfileComponent } from '../components/peer-profile/peer-profile.component';
import { SettingsDialogComponent } from '../components/settings/settings-dialog.component';
import { UploadDetailDialogComponent } from '../components/upload-detail-dialog/upload-detail-dialog.component';
import { PasteDialogComponent } from '../lib/chat-input/paste-dialog.component';
import { DIALOG_COMPONENTS } from './dialog-components';
import { PopupType } from './dialog-contracts';
import { DialogLifecycle } from './dialog-lifecycle';

const componentDict: Record<PopupType, () => Type<DialogLifecycle>> = {
  [PopupType.GROUP_INFO]: () => GroupInfoComponent,
  [PopupType.GROUP_MEMBERS]: () => GroupInfoComponent,
  [PopupType.PEER_PROFILE]: () => PeerProfileComponent,
  [PopupType.GROUP_JOIN_REQUESTS]: () => GroupJoinRequestsComponent,
  [PopupType.FRIEND_REQUESTS]: () => FriendRequestsComponent,
  [PopupType.FRIEND_INVITE]: () => FriendInviteDialogComponent,
  [PopupType.NEW_GROUP]: () => NewGroupComponent,
  [PopupType.EDIT_PROFILE]: () => EditProfileComponent,
  [PopupType.AVATAR_EDITOR]: () => AvatarEditorComponent,
  [PopupType.CONFIRM]: () => ConfirmDialogComponent,
  [PopupType.DOWNLOAD_DELETE]: () => DownloadDeleteDialogComponent,
  [PopupType.LOGOUT_DECISION]: () => LogoutDecisionDialogComponent,
  [PopupType.LOGOUT_RETRY]: () => LogoutRetryDialogComponent,
  [PopupType.CLIENT_INCOMPATIBLE]: () => ClientIncompatibleDialogComponent,
  [PopupType.UPLOAD_DETAIL]: () => UploadDetailDialogComponent,
  [PopupType.DOWNLOAD_DETAIL]: () => DownloadDetailDialogComponent,
  [PopupType.FORWARD]: () => ForwardDialogComponent,
  [PopupType.LINK_ORIGINAL]: () => LinkOriginalDialogComponent,
  [PopupType.LINK_CARD_GENERATION]: () => LinkCardGenerationDialogComponent,
  [PopupType.CONTACT_IDENTITY]: () => ContactIdentityDialogComponent,
  [PopupType.CONTACT_PICKER]: () => ContactPickerDialogComponent,
  [PopupType.GROUP_ANNOUNCEMENT]: () => GroupAnnouncementComponent,
  [PopupType.PASTE_CONFIRM]: () => PasteDialogComponent,
};

export const provideDialogComponents = () => ({
  provide: DIALOG_COMPONENTS,
  useValue: {
    popups: componentDict,
    settingsDialog: SettingsDialogComponent,
  },
});
