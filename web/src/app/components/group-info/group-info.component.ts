import {
  Component,
  computed,
  effect,
  inject,
  input,
  OnInit,
  OnDestroy,
  signal,
  untracked,
  ChangeDetectionStrategy,
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ProfileNamespaceRepository } from '../../services/profile-namespace-store.service';
import { namespaceDisplayDomain } from '../../services/profile-namespace-domain';
import { NavStateMachineService } from '../../services/nav-state.service';
import {
  Subscription,
  firstValueFrom,
  catchError,
  map,
  of,
  startWith,
  switchMap,
} from 'rxjs';
import { RouteService, PopupType } from '../../services/route.service';
import { IconComponent, AppIconType } from '../icon/icon.component';
import { MatButtonModule } from '@angular/material/button';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { FormsModule } from '@angular/forms';
import { TranslocoService, TranslocoPipe } from '@jsverse/transloco';
import { GroupService } from '../../services/group.service';
import { SessionStateService } from '../../services/session-state.service';
import { ConversationListService } from '../../services/conversation-list.service';
import { ConversationItem } from '../../services/model';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { SnapshotAvatarComponent } from '../user-avatar/snapshot-avatar.component';
import { UserAvatarType } from '../user-avatar/model';
import { ThreadAliasEditorComponent } from '../thread-alias-editor/thread-alias-editor.component';
import { apiPrefix } from '../../services/constants';
import { finalize } from 'rxjs';
import { translateBizResult } from '../../services/biz-code';
import { ToastService } from '../../services/toast.service';
import { MESSAGE_THREAD_ADAPTER } from '../message-thread/message-thread-adapter';
import {
  MemberProfileRepository,
  type ResolvedMemberProfile,
} from '../../services/member-profile-store.service';
import { VirtualInfiniteListComponent } from '../virtual-infinite-list/virtual-infinite-list.component';
import { PageHeaderComponent } from '../page-header/page-header.component';
import {
  limitUnicodeCodePoints,
  unicodeCodePointLength,
} from '../../lib/unicode-text';
import { ContactCardShareService } from '../../services/contact-card-share.service';
import { hasUnreadGroupJoinRequests } from '../../services/group-join-request-state';
import {
  conversationAvatarProfile,
  groupMemberAvatarProfile,
  type AvatarProfileRef,
} from '../../services/avatar-profile-ref';
import {
  currentGroupAnnouncement,
  isGroupMetaCurrent,
} from '../../services/group-announcement';

type Role = 'OWNER' | 'ADMIN' | 'MEMBER';

/**
 * Group info panel: identity (editable by admin+), roster with roles, and the role-gated membership
 * actions (set-role / transfer / kick / leave / invite). Rendered in the `aside` auxiliary outlet
 * (`chat/:threadId/(aside:group-info)`); it resolves its conversation from the parent route's
 * `:threadId` + the shared list.
 *
 * Authorization is mirrored from the server: the owner manages admins/members and may transfer; admins
 * may kick members; everyone may leave (the owner must transfer first). The server enforces every rule
 * regardless of what this client shows.
 */
@Component({
  selector: 'app-group-info',
  imports: [
    IconComponent,
    MatButtonModule,
    MatSlideToggleModule,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    MatMenuModule,
    MatProgressSpinnerModule,
    FormsModule,
    DemandAvatarComponent,
    SnapshotAvatarComponent,
    TranslocoPipe,
    ThreadAliasEditorComponent,
    PageHeaderComponent,
    VirtualInfiniteListComponent,
  ],
  templateUrl: './group-info.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './group-info.component.scss',
})
export class GroupInfoComponent implements OnInit, OnDestroy {
  readonly AppIconType = AppIconType;
  readonly UserAvatarType = UserAvatarType;

  private readonly nav = inject(NavStateMachineService);
  private readonly groupService = inject(GroupService);
  private readonly memberProfiles = inject(MemberProfileRepository);
  private readonly sessionState = inject(SessionStateService);
  private readonly convList = inject(ConversationListService);
  private readonly routeService = inject(RouteService);
  private readonly http = inject(HttpClient);
  private readonly transloco = inject(TranslocoService);
  private readonly toast = inject(ToastService);
  private readonly threadAdapter = inject(MESSAGE_THREAD_ADAPTER);
  private readonly contactCardShare = inject(ContactCardShareService);

  /** The open thread id (template-bound for the alias editor). */
  readonly threadId = this.convList.activeThreadId;

  groupProfileRef(): AvatarProfileRef | undefined {
    const thread = this.userMsgTrd();
    return thread?.type === 'GROUP'
      ? conversationAvatarProfile(thread)
      : undefined;
  }

  memberProfileRef(
    member: ResolvedMemberProfile,
  ): AvatarProfileRef | undefined {
    const thread = this.userMsgTrd();
    return thread?.type === 'GROUP'
      ? groupMemberAvatarProfile(thread, member)
      : undefined;
  }
  /** The panel is open over the currently-viewed chat — read its id + item from the shared list. */
  readonly userMsgTrd = computed<ConversationItem | undefined>(() => {
    const id = this.convList.activeThreadId();
    return id !== undefined
      ? this.convList.items().find((t) => t.threadId === id)
      : undefined;
  });

  /** Live display-profile refresh subscription for the currently open group. */
  private rosterSub?: Subscription;

  readonly roster = signal<ResolvedMemberProfile[]>([]);
  readonly loading = signal(true);
  readonly loadingMore = signal(false);
  readonly rosterHasMore = signal(false);
  readonly rosterError = signal(false);
  readonly rosterReset = signal(0);
  readonly memberItemKey = (_index: number, member: ResolvedMemberProfile) =>
    member.identityKey;
  readonly busy = signal(false); // a mutation is in flight (disables action buttons)
  readonly blockedSaving = signal(false);
  readonly blockedControl = signal(false);
  readonly mutedSaving = signal(false);
  readonly pinnedSaving = signal(false);

  /** Render the roster-management drill-down while reusing this component's member data and actions. */
  readonly memberManagerMode = input(false);
  readonly memberQuery = signal('');

  /** Whether the admin-only group-profile editor is open as a second-level panel. */
  readonly editing = signal(false);
  readonly nameEdit = signal('');
  /** Max length of the group description. */
  readonly DESC_MAX = 240;
  /** Staged description while editing (admin+); seeded from the current value on beginEdit. */
  readonly descEdit = signal('');
  /** Staged avatar write value: the uploaded server-side storage coordinate submitted on save. */
  readonly pendingAvatar = signal<string | undefined>(undefined);
  /** Local cropped-file preview of the staged upload; display only, never persisted. */
  readonly avatarPreviewUrl = signal<string | undefined>(undefined);
  private avatarUpload?: Subscription;
  private destroyed = false;

  nameEditLength(): number {
    return unicodeCodePointLength(this.nameEdit());
  }

  descEditLength(): number {
    return unicodeCodePointLength(this.descEdit());
  }

  onNameEditInput(value: string): void {
    this.nameEdit.set(limitUnicodeCodePoints(value, 31));
  }

  onDescEditInput(value: string): void {
    this.descEdit.set(limitUnicodeCodePoints(value, this.DESC_MAX));
  }

  readonly myUserId = computed(() => this.sessionState.account()?.userId);
  readonly sessionAccount = computed(
    () => this.sessionState.account()?.account,
  );
  /** The caller's role is the current user's thread-feed projection. */
  readonly myRole = computed<Role | null>(() => {
    const thread = this.userMsgTrd();
    return thread?.type === 'GROUP' ? thread.role : null;
  });
  readonly isOwner = computed(() => this.myRole() === 'OWNER');
  readonly isAdmin = computed(
    () => this.myRole() === 'OWNER' || this.myRole() === 'ADMIN',
  );
  readonly hasUnreadJoinRequests = computed(() => {
    return hasUnreadGroupJoinRequests(this.userMsgTrd());
  });
  readonly overviewMembers = computed(() => this.roster().slice(0, 5));
  readonly remainingMemberCount = computed(() =>
    Math.max(
      0,
      (this.groupMeta()?.memberCount ?? 0) - this.overviewMembers().length,
    ),
  );
  readonly canLeave = computed(() => !this.isOwner());
  readonly confirmDissolve = signal(false);
  readonly announcementEditing = signal(false);
  readonly announcementDraft = signal('');
  readonly announcementLength = computed(() =>
    unicodeCodePointLength(this.announcementDraft()),
  );
  readonly hasAnnouncement = computed(
    () => currentGroupAnnouncement(this.userMsgTrd()) !== null,
  );
  readonly canEditAnnouncement = computed(
    () =>
      this.isAdmin() &&
      isGroupMetaCurrent(this.userMsgTrd()) &&
      this.userMsgTrd()?.publisherNamespaceId === 0,
  );

  openAnnouncement(): void {
    const thread = this.userMsgTrd();
    const announcement = currentGroupAnnouncement(thread);
    if (!thread || !announcement) return;
    this.routeService.popupDlg(
      PopupType.GROUP_ANNOUNCEMENT,
      {
        threadId: thread.threadId,
        feedId: announcement.feedId,
        text: announcement.text,
        createdAt: announcement.createdAt,
        originCreatedAt: announcement.originCreatedAt,
      },
      undefined,
      { scopeThreadId: thread.threadId },
    );
  }

  beginAnnouncementEdit(): void {
    if (!this.canEditAnnouncement()) return;
    this.announcementDraft.set(
      currentGroupAnnouncement(this.userMsgTrd())?.text ?? '',
    );
    this.announcementEditing.set(true);
  }

  confirmAnnouncementClear(): void {
    this.routeService.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.TRASH,
        titleKey: 'group.announcementClear',
        messageKey: 'group.announcementClearConfirm',
        confirmKey: 'group.announcementClear',
        danger: true,
      },
      (confirmed) => {
        if (confirmed?.action === 'confirm')
          void this.saveAnnouncement(true);
      },
    );
  }

  async saveAnnouncement(clear = false): Promise<void> {
    const threadId = this.threadId();
    const text = clear ? null : this.announcementDraft();
    if (
      threadId === undefined ||
      !this.canEditAnnouncement() ||
      this.busy() ||
      (text !== null &&
        (unicodeCodePointLength(text) < 1 ||
          unicodeCodePointLength(text) > 4096))
    )
      return;
    this.busy.set(true);
    try {
      const response = await firstValueFrom(
        this.groupService.setAnnouncement(threadId, text),
      );
      if (response.code !== 0) throw new Error(response.message);
      this.announcementEditing.set(false);
    } catch {
      this.toast.warn(this.transloco.translate('group.announcementSaveFailed'));
    } finally {
      this.busy.set(false);
    }
  }

  readonly groupMeta = computed(() => {
    const thread = this.userMsgTrd();
    return thread?.type === 'GROUP' ? thread.meta : undefined;
  });
  private readonly namespaces = inject(ProfileNamespaceRepository);
  readonly displayDomain = toSignal(
    toObservable(this.userMsgTrd).pipe(
      switchMap((thread) =>
        thread
          ? this.namespaces
              .resolve({
                publisherNamespaceId: 0,
                profileNamespaceId: thread.publisherNamespaceId,
              })
              .pipe(
                map((binding) => namespaceDisplayDomain(binding) ?? ''),
                startWith(''),
                catchError(() => of('')),
              )
          : of(''),
      ),
    ),
    { initialValue: '' },
  );
  readonly readOnly = computed(
    () => this.userMsgTrd()?.conversationState === 'READ_ONLY',
  );
  readonly groupId = computed(() =>
    this.userMsgTrd()?.type === 'GROUP' ? this.threadId() : undefined,
  );

  constructor() {
    effect(() => {
      const threadId = this.threadId();
      const groupMetaFeedId = this.groupMeta()?.groupMetaFeedId;
      const search = this.memberQuery();
      if (
        threadId !== undefined &&
        groupMetaFeedId !== undefined &&
        !this.readOnly()
      ) {
        void search;
        untracked(() => void this.loadMembers());
      }
    });
    effect(() => {
      const blocked = this.userMsgTrd()?.blocked === true;
      if (!this.blockedSaving())
        untracked(() => this.blockedControl.set(blocked));
    });
  }

  ngOnInit() {
    this.rosterSub = this.memberProfiles.changed$.subscribe((threadIds) => {
      const threadId = this.threadId();
      if (threadId !== undefined && threadIds.includes(threadId))
        void this.loadMembers();
    });
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.rosterRequest++;
    this.rosterSub?.unsubscribe();
    this.clearStagedAvatar();
  }

  private rosterRequest = 0;
  private rosterCursor: string | null = null;

  async loadMembers() {
    const request = ++this.rosterRequest;
    const threadId = this.threadId();
    if (threadId === undefined || this.readOnly()) return;
    this.roster.set([]);
    this.rosterCursor = null;
    this.rosterHasMore.set(false);
    this.rosterError.set(false);
    this.rosterReset.update((value) => value + 1);
    this.loadingMore.set(false);
    this.loading.set(true);
    try {
      const page = await this.memberProfiles.queryRosterPage(threadId, {
        take: 50,
        search: this.memberQuery(),
      });
      if (request !== this.rosterRequest) return;
      this.roster.set(page.items);
      this.rosterCursor = page.nextCursor;
      this.rosterHasMore.set(page.nextCursor !== null);
    } catch {
      if (request === this.rosterRequest) {
        this.rosterError.set(true);
        this.showNetworkError();
      }
    } finally {
      if (request === this.rosterRequest) this.loading.set(false);
    }
  }

  async loadMoreMembers(): Promise<void> {
    const threadId = this.threadId();
    const current = this.roster();
    if (
      threadId === undefined ||
      this.readOnly() ||
      this.loading() ||
      !this.rosterHasMore() ||
      this.loadingMore() ||
      current.length === 0
    )
      return;
    const request = this.rosterRequest;
    this.loadingMore.set(true);
    this.rosterError.set(false);
    try {
      const page = await this.memberProfiles.queryRosterPage(threadId, {
        cursor: this.rosterCursor,
        take: 50,
        search: this.memberQuery(),
      });
      if (request !== this.rosterRequest) return;
      this.roster.update((members) => [...members, ...page.items]);
      this.rosterCursor = page.nextCursor;
      this.rosterHasMore.set(page.nextCursor !== null);
    } catch {
      if (request === this.rosterRequest) {
        this.rosterError.set(true);
        this.showNetworkError();
      }
    } finally {
      if (request === this.rosterRequest) this.loadingMore.set(false);
    }
  }

  retryMembers(): void {
    if (this.roster().length) void this.loadMoreMembers();
    else void this.loadMembers();
  }

  /** Whether the caller has any action available on this member row. */
  canActOn(m: ResolvedMemberProfile): boolean {
    const me = this.sessionState.account();
    if (
      me !== undefined &&
      m.account === me.account &&
      m.namespaceId === me.namespaceId
    )
      return false; // never on self
    const role = this.myRole();
    if (role === 'OWNER') return m.role !== 'OWNER'; // owner acts on every non-owner
    if (role === 'ADMIN') return m.role === 'MEMBER'; // admin only on members
    return false;
  }

  /** Privileged-role actions (admin grant, ownership transfer) only apply to
   * local members: the group origin refuses them for members on other servers,
   * so the owner menu does not offer them there. */
  canChangePrivilegedRole(m: ResolvedMemberProfile): boolean {
    return this.isOwner() && m.namespaceId === 0;
  }

  /** The non-current role an owner can switch a member to (admin↔member toggle; never OWNER). */
  toggleRoleLabel(m: ResolvedMemberProfile): 'ADMIN' | 'MEMBER' {
    return m.role === 'ADMIN' ? 'MEMBER' : 'ADMIN';
  }
  /** Localized role name for badges / the "Make …" action (reads the active language). */
  roleName(role: string): string {
    return this.transloco.translate('group.role.' + role.toLowerCase());
  }
  // ── mutations: each reloads the roster so role badges / membership reflect the server ──

  doSetRole(m: ResolvedMemberProfile) {
    const role = this.toggleRoleLabel(m);
    const settingAdmin = role === 'ADMIN';
    this.routeService.popupDlg(
      PopupType.CONFIRM,
      {
        titleKey: settingAdmin ? 'group.setAdmin' : 'group.unsetAdmin',
        messageKey: settingAdmin
          ? 'group.setAdminConfirm'
          : 'group.unsetAdminConfirm',
        messageParams: { name: m.name },
        confirmKey: settingAdmin ? 'group.setAdmin' : 'group.unsetAdmin',
        cancelKey: 'common.cancel',
        icon: AppIconType.PERSON_ADMIN,
      },
      (result) => {
        if (result?.action === 'confirm') this.setRole(m, role);
      },
    );
  }

  private setRole(m: ResolvedMemberProfile, role: 'ADMIN' | 'MEMBER') {
    const id = this.groupId();
    if (id === undefined) return;
    this.busy.set(true);
    this.groupService
      .setRole({
        groupId: id,
        account: m.account,
        namespaceId: m.namespaceId,
        role,
      })
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: (res) => {
          if (res.code !== 0) return this.showBusinessError(res);
          this.loadMembers();
        },
        error: () => this.showNetworkError(),
      });
  }

  askKick(m: ResolvedMemberProfile) {
    this.routeService.popupDlg(
      PopupType.CONFIRM,
      {
        titleKey: 'group.kick',
        messageKey: 'group.kickConfirm',
        messageParams: { name: m.name },
        confirmKey: 'group.kick',
        cancelKey: 'common.cancel',
        icon: AppIconType.PERSON_REMOVE,
      },
      (result) => {
        if (result?.action === 'confirm') this.kick(m);
      },
    );
  }
  askTransfer(m: ResolvedMemberProfile) {
    this.routeService.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.PERSON_ADMIN,
        titleKey: 'group.transferOwner',
        messageKey: 'group.transferOwnerConfirm',
        messageParams: { name: m.name },
        confirmKey: 'group.confirmTransfer',
        cancelKey: 'common.cancel',
        danger: true,
      },
      (result) => {
        if (result?.action === 'confirm') this.transfer(m);
      },
    );
  }

  private kick(m: ResolvedMemberProfile) {
    const id = this.groupId();
    if (id === undefined) return;
    this.busy.set(true);
    this.groupService
      .kickMember({
        groupId: id,
        account: m.account,
        namespaceId: m.namespaceId,
      })
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: (res) => {
          if (res.code !== 0) return this.showBusinessError(res);
          this.loadMembers();
        },
        error: () => this.showNetworkError(),
      });
  }

  private transfer(m: ResolvedMemberProfile) {
    const id = this.groupId();
    if (id === undefined) return;
    this.busy.set(true);
    this.groupService
      .transferOwnership({
        groupId: id,
        account: m.account,
        namespaceId: m.namespaceId,
      })
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: (res) => {
          if (res.code !== 0) return this.showBusinessError(res);
          this.loadMembers();
        },
        error: () => this.showNetworkError(),
      });
  }

  confirmLeave() {
    if (this.isOwner()) {
      this.routeService.popupDlg(
        PopupType.CONFIRM,
        {
          icon: AppIconType.PERSON_ADMIN,
          titleKey: 'group.leaveOwnerTitle',
          messageKey: 'group.leaveOwnerConfirm',
          confirmKey: 'group.transferIdentity',
          cancelKey: 'common.cancel',
        },
        (result) => {
          if (result?.action !== 'confirm') return;
          this.openMemberManager();
        },
      );
      return;
    }
    this.routeService.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.LOG_OUT,
        titleKey: 'chat.leaveConfirmTitle',
        messageKey: 'chat.menuLeaveGroupConfirm',
        confirmKey: 'group.leave',
        cancelKey: 'common.cancel',
        danger: true,
      },
      (result) => {
        if (result?.action !== 'confirm') return;
        void this.leave();
      },
    );
  }

  private async leave() {
    const id = this.groupId();
    if (id === undefined || !this.canLeave() || this.busy()) return;
    this.busy.set(true);
    try {
      const res = await firstValueFrom(
        this.groupService.leaveGroup({ groupId: id }),
      );
      if (res.code !== 0) return this.showBusinessError(res);
      this.convList.applyThreadMeta(id, { conversationState: 'READ_ONLY' });
      this.nav.closeAside();
    } catch {
      this.showNetworkError();
    } finally {
      this.busy.set(false);
      this.convList.load();
    }
  }

  confirmDissolveAction() {
    this.routeService.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.TRASH,
        titleKey: 'group.dissolve',
        messageKey: 'group.dissolveConfirm',
        confirmKey: 'group.dissolve',
        cancelKey: 'common.cancel',
        danger: true,
      },
      (result) => {
        if (result?.action !== 'confirm') return;
        void this.dissolve();
      },
    );
  }

  private async dissolve() {
    const id = this.groupId();
    if (id === undefined || !this.isOwner() || this.readOnly() || this.busy())
      return;
    this.busy.set(true);
    try {
      const res = await firstValueFrom(
        this.groupService.dissolveGroup({ groupId: id }),
      );
      if (res.code !== 0) return this.showBusinessError(res);
      this.nav.closeAside();
      void this.convList
        .refreshAfterMutation()
        .catch((error) =>
          console.warn('[group] post-dissolution state refresh failed', error),
        );
    } catch {
      this.showNetworkError();
    } finally {
      this.busy.set(false);
      this.convList.load();
    }
  }

  setBlocked(blocked: boolean): void {
    const trd = this.userMsgTrd();
    if (!trd || this.blockedSaving()) return;
    this.blockedControl.set(blocked);
    this.blockedSaving.set(true);
    this.threadAdapter
      .setBlocked({ threadId: trd.threadId, blocked })
      .pipe(finalize(() => this.blockedSaving.set(false)))
      .subscribe({
        next: (res) => {
          if (res.code !== 0) {
            this.blockedControl.set(!blocked);
            return this.showBusinessError(res);
          }
          this.convList.applyThreadMeta(trd.threadId, { blocked });
        },
        error: () => {
          this.blockedControl.set(!blocked);
          this.showNetworkError();
        },
      });
  }

  shareGroup(): void {
    const trd = this.userMsgTrd();
    if (trd) this.contactCardShare.open(trd);
  }

  openSearch(): void {
    this.nav.closeAside();
    this.nav.openSearch();
  }

  setMuted(muted: boolean): void {
    const trd = this.userMsgTrd();
    if (!trd || this.mutedSaving()) return;
    const previous = trd.muted;
    this.convList.applyThreadMeta(trd.threadId, { muted });
    this.mutedSaving.set(true);
    this.threadAdapter
      .setMuted({ threadId: trd.threadId, muted })
      .pipe(finalize(() => this.mutedSaving.set(false)))
      .subscribe({
        next: (res) => {
          if (res.code === 0) return;
          this.convList.applyThreadMeta(trd.threadId, { muted: previous });
          this.showBusinessError(res);
        },
        error: () => {
          this.convList.applyThreadMeta(trd.threadId, { muted: previous });
          this.showNetworkError();
        },
      });
  }

  setPinned(pinned: boolean): void {
    const trd = this.userMsgTrd();
    if (!trd || this.pinnedSaving()) return;
    const previous = trd.pinned;
    const previousPinnedAt = trd.pinnedAt;
    this.convList.applyThreadMeta(trd.threadId, {
      pinned,
      pinnedAt: pinned ? Date.now() : null,
    });
    this.pinnedSaving.set(true);
    this.threadAdapter
      .setPinned({ threadId: trd.threadId, pinned })
      .pipe(finalize(() => this.pinnedSaving.set(false)))
      .subscribe({
        next: (res) => {
          if (res.code === 0) return;
          this.convList.applyThreadMeta(trd.threadId, {
            pinned: previous,
            pinnedAt: previousPinnedAt,
          });
          this.showBusinessError(res);
        },
        error: () => {
          this.convList.applyThreadMeta(trd.threadId, {
            pinned: previous,
            pinnedAt: previousPinnedAt,
          });
          this.showNetworkError();
        },
      });
  }

  // ── identity editing (admin+) ──

  beginEdit() {
    if (!this.isAdmin() || this.readOnly() || this.groupMeta() === undefined)
      return;
    this.nameEdit.set(this.userMsgTrd()!.profile.name);
    this.descEdit.set(this.userMsgTrd()!.profile.bio ?? '');
    this.clearStagedAvatar();
    this.editing.set(true);
  }
  cancelEdit() {
    this.editing.set(false);
    this.clearStagedAvatar();
  }

  /** Pick a new avatar via the cropper; preview locally and stage the uploaded write value. */
  pickAvatar(fileInput: HTMLInputElement) {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    this.routeService.popupDlg(PopupType.AVATAR_EDITOR, { file }, (res) => {
      if (res?.file && !this.destroyed && this.editing())
        this.uploadAvatar(res.file);
    });
  }

  private uploadAvatar(file: File) {
    // Local preview from the cropped file; the uploaded URL is only the write value for saving.
    this.clearStagedAvatar();
    this.busy.set(true);
    this.avatarPreviewUrl.set(URL.createObjectURL(file));
    // /upload/avatar runs the server-side sharp cover-crop, so it needs only the file (no w/h —
    // avatars are square). Returns { avatar } (a /uploads/avatars/ url) which we stage on the group.
    const fd = new FormData();
    fd.append('file', file);
    this.avatarUpload = this.http
      .post<{
        code: number;
        data?: { avatar: string };
      }>(`${apiPrefix()}/upload/avatar`, fd)
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: (res) => {
          this.busy.set(false);
          if (res?.code === 0 && res.data?.avatar)
            this.pendingAvatar.set(res.data.avatar);
          else this.clearStagedAvatar();
        },
        error: () => {
          this.clearStagedAvatar();
          this.busy.set(false);
        },
      });
  }

  /** A staged write value is only valid together with its preview and a successful upload. */
  private clearStagedAvatar(): void {
    this.avatarUpload?.unsubscribe();
    this.avatarUpload = undefined;
    const url = this.avatarPreviewUrl();
    if (url) URL.revokeObjectURL(url);
    this.avatarPreviewUrl.set(undefined);
    this.pendingAvatar.set(undefined);
  }

  saveEdit() {
    const id = this.groupId();
    // Entry-visibility already gates the editor to admins; the server remains
    // the authority, so a mid-edit demotion surfaces through its business
    // error instead of a silent client-side refusal.
    if (id === undefined || this.busy() || !this.editing()) return;
    const name = this.nameEdit().trim();
    if (!name) return;
    const avatar = this.pendingAvatar();
    this.busy.set(true);
    this.groupService
      .updateGroup({ groupId: id, name, description: this.descEdit(), avatar })
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: (res) => {
          if (res.code !== 0) return this.showBusinessError(res);
          this.editing.set(false);
          this.clearStagedAvatar();
          // The persisted group name/avatar changed; refresh the shared conversation list so the chat
          // list + the open chat header re-render with the new identity.
          this.convList.load();
          // Update the input's group object in place so this panel flips to the new identity instantly
          // (inputs are readonly; reflect via the roster reload + the conversation-list refresh above).
          this.loadMembers();
        },
        error: () => this.showNetworkError(),
      });
  }

  openInvitesAndRequests(): void {
    this.nav.openGroupJoinRequests(this.userMsgTrd());
  }

  openMemberManager(): void {
    if (this.readOnly()) return;
    this.nav.pushAside('group-members');
  }

  private showBusinessError(res: {
    code: number;
    message: string;
    messageKey?: string;
  }) {
    this.toast.warn(translateBizResult(res, this.transloco));
  }

  private showNetworkError() {
    this.toast.warn(this.transloco.translate('errors.networkError'));
  }

  /** Close the aside (back to the chat). Clears the aside signal — back won't re-open it. */
  goBack() {
    this.nav.closeAside();
  }
}
