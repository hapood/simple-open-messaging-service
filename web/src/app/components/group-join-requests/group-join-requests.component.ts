import { DialogRef } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { abortWork } from '../../services/session/abort-work';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { parseRequestSnapshot } from '../../../../../shared/request-snapshot';
import type { RequestRecord } from '../../../../../shared/relationship-request';
import type { AvatarProfileRef } from '../../services/avatar-profile-ref';
import { RequestProjectionStatus } from '../../../../../shared/request-projection-status';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  Input,
  OnInit,
  OnDestroy,
  signal,
} from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { defer, EMPTY, finalize, Observable } from 'rxjs';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { MatButtonModule } from '@angular/material/button';
import { MatTabsModule } from '@angular/material/tabs';
import { GroupService } from '../../services/group.service';
import type { User } from '../../services/model';
import { ConversationService } from '../../services/conversation.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import { PageHeaderComponent } from '../page-header/page-header.component';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { SnapshotAvatarComponent } from '../user-avatar/snapshot-avatar.component';
import { UserAvatarType } from '../user-avatar/model';
import { UserIdentityLabelComponent } from '../user-identity-label/user-identity-label.component';
import { ToastService } from '../../services/toast.service';
import { translateBizResult } from '../../services/biz-code';
import { IdentitySearch } from '../../services/identity-search';
import { IdentitySearchComponent } from '../identity-search/identity-search.component';
import {
  hasUnreadGroupJoinRequests,
  mergeGroupJoinRequestPage,
} from '../../services/group-join-request-state';
import { VirtualInfiniteListComponent } from '../virtual-infinite-list/virtual-infinite-list.component';
import { NamespaceDomainPipe } from '../../pipes/namespace-domain.pipe';

type RequestListKind = 'INVITATION' | 'APPLICATION';

@Component({
  selector: 'app-group-join-requests',
  imports: [
    IdentitySearchComponent,
    AsyncPipe,
    MatButtonModule,
    MatTabsModule,
    PageHeaderComponent,
    TranslocoPipe,
    DemandAvatarComponent,
    SnapshotAvatarComponent,
    UserIdentityLabelComponent,
    NamespaceDomainPipe,
    VirtualInfiniteListComponent,
  ],
  templateUrl: './group-join-requests.component.html',
  styleUrl: './group-join-requests.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GroupJoinRequestsComponent implements OnInit, OnDestroy {
  static readonly presentation: DialogPresentation = {
    layout: 'drawer',
    width: 400,
  };

  private readonly dialogRef = inject(DialogRef);
  requestBack(): void {
    this.dialogRef.close();
  }

  @Input({ required: true }) threadId!: number;
  @Input() initialTab?: 'invitations' | 'applications';
  /** Frozen on mount: compact chat animations may retain the previous activeThreadId. */
  private groupThreadId?: number;
  readonly UserAvatarType = UserAvatarType;
  private readonly groups = inject(GroupService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly conversations = inject(ConversationService);
  private readonly nav = inject(NavStateMachineService);
  private readonly toast = inject(ToastService);
  private readonly transloco = inject(TranslocoService);

  readonly activeTab = signal(0);
  readonly requestItemKey = (_index: number, request: RequestRecord) =>
    request.id;
  readonly candidateItemKey = (_index: number, candidate: User) =>
    this.candidateKey(candidate);
  readonly invitationsError = signal(false);
  readonly applicationsError = signal(false);
  readonly invitations = signal<RequestRecord[]>([]);
  readonly applications = signal<RequestRecord[]>([]);
  readonly lookup = new IdentitySearch();
  readonly loadingInvitations = signal(false);
  readonly loadingApplications = signal(false);
  readonly invitationsHasMore = signal(false);
  readonly applicationsHasMore = signal(false);
  readonly acting = signal<ReadonlySet<string>>(new Set());
  readonly inviting = signal<ReadonlySet<string>>(new Set());
  readonly searchText = signal('');

  private readonly loadedTabs = new Set<RequestListKind>();

  private isCurrent(): boolean {
    return !this.destroyRef.destroyed && !this.dialogRef.signal.aborted;
  }

  private scoped<T>(source: Observable<T>): Observable<T> {
    // Abort events do not replay: check again at subscription time before
    // admitting work, including subscriptions started after unbind.
    return defer(() =>
      this.isCurrent()
        ? source.pipe(
            abortWork(this.dialogRef.signal),
            takeUntilDestroyed(this.destroyRef),
          )
        : EMPTY,
    );
  }

  private invitationBefore?: string;
  private applicationBefore?: string;

  ngOnInit(): void {
    const stopSearch = () => this.lookup.cancel();
    this.dialogRef.signal.addEventListener('abort', stopSearch, { once: true });
    this.destroyRef.onDestroy(() => {
      this.dialogRef.signal.removeEventListener('abort', stopSearch);
    });
    if (!this.isCurrent()) {
      stopSearch();
      return;
    }
    const threadId = this.threadId;
    this.groupThreadId = threadId;
    const thread = this.conversations
      .items()
      .find((item) => item.threadId === threadId);
    const hasUnreadApplications = hasUnreadGroupJoinRequests(thread);
    if (
      this.initialTab === 'applications' ||
      (this.initialTab === undefined && hasUnreadApplications)
    ) {
      this.activeTab.set(1);
      void this.loadRequests('APPLICATION', false);
    } else {
      void this.loadRequests('INVITATION', false);
    }
  }

  invitationSnapshot(request: RequestRecord) {
    return parseRequestSnapshot(
      request.direction === 'OUTGOING' ? request.snapshot : null,
    );
  }

  applicationProfile(request: RequestRecord): AvatarProfileRef {
    const authorProfile =
      request.direction === 'INCOMING' ? request.authorProfile : null;
    return {
      account: request.author.account,
      publisherNamespaceId: request.author.namespaceId,
      profileNamespaceId: authorProfile?.profileNamespaceId ?? 0,
      rev: authorProfile?.profileRev ?? 0,
      linked: request.status === 'REQUESTED' || request.status === 'ACCEPTED',
    };
  }

  /** Requests act by permanent request id; invite candidates have none yet. */
  requestKey(request: RequestRecord): string {
    return request.id;
  }

  close(): void {
    this.requestBack();
  }

  setTab(index: number): void {
    this.activeTab.set(index);
    const kind = index === 1 ? 'APPLICATION' : 'INVITATION';
    if (!this.loadedTabs.has(kind)) void this.loadRequests(kind, false);
  }

  search(): void {
    if (!this.isCurrent()) return;
    this.lookup.search(this.searchText(), {
      reject: (user) => (user.isGroup ? 'group.cannotInviteGroup' : null),
    });
  }

  cancelSearch(): void {
    this.lookup.cancel();
    this.searchText.set('');
  }

  loadMoreRequests(kind: RequestListKind): void {
    void this.loadRequests(kind, true);
  }

  retryRequests(kind: RequestListKind): void {
    const rows =
      kind === 'INVITATION' ? this.invitations() : this.applications();
    void this.loadRequests(kind, rows.length > 0);
  }

  handleApplication(application: RequestRecord, accept: boolean): void {
    const groupId = this.groupThreadId;
    const key = this.requestKey(application);
    if (!this.isCurrent() || groupId === undefined || this.acting().has(key))
      return;
    this.addActing(key);
    this.scoped(
      accept
        ? this.groups.acceptJoinRequest({ groupId, requestId: application.id })
        : this.groups.rejectJoinRequest({ groupId, requestId: application.id }),
    )
      .pipe(finalize(() => this.removeActing(key)))
      .subscribe({
        next: (res) => {
          if (res.code !== 0) return this.showBusinessError(res);
          if (res.data?.status !== 'OK') {
            this.toast.warn(
              this.transloco.translate(
                res.data?.status === 'EXPIRED'
                  ? 'errors.requestExpired'
                  : 'errors.requestStale',
              ),
            );
          }
          // TODO: Observe committed request projections. Command acknowledgement
          // neither changes the row locally nor triggers a compensating page reload.
        },
        error: () => {
          if (this.isCurrent()) this.showNetworkError();
        },
      });
  }

  revokeInvitation(invitation: RequestRecord): void {
    const groupId = this.groupThreadId;
    const key = this.requestKey(invitation);
    if (!this.isCurrent() || groupId === undefined || this.acting().has(key))
      return;
    this.addActing(key);
    this.scoped(
      this.groups.revokeInvitation({
        groupId,
        requestId: invitation.id,
      }),
    )
      .pipe(finalize(() => this.removeActing(key)))
      .subscribe({
        next: (res) => {
          if (res.code !== 0) return this.showBusinessError(res);
          if (res.data?.status !== 'OK') {
            this.toast.warn(
              this.transloco.translate(
                res.data?.status === 'EXPIRED'
                  ? 'errors.requestExpired'
                  : 'errors.requestStale',
              ),
            );
          }
          // TODO: Consume committed withdrawal through the request projection.
        },
        error: () => {
          if (this.isCurrent()) this.showNetworkError();
        },
      });
  }

  invitationState(user: User): 'AVAILABLE' | 'INVITED' {
    const key = this.candidateKey(user);
    const pending = this.invitations().some(
      (request) =>
        request.status === 'REQUESTED' &&
        new Date(request.expiresAt ?? 0).getTime() > Date.now() &&
        this.candidateKey(request.receiver) === key,
    );
    return pending ? 'INVITED' : 'AVAILABLE';
  }

  candidateKey(candidate: { account: string; namespaceId: number }): string {
    return JSON.stringify([candidate.namespaceId, candidate.account]);
  }

  invite(candidate: User): void {
    const groupId = this.groupThreadId;
    const key = this.candidateKey(candidate);
    if (!this.isCurrent() || groupId === undefined || this.inviting().has(key))
      return;
    this.inviting.update((ids) => new Set(ids).add(key));
    this.scoped(
      this.groups
        .inviteUsers({
          groupId,
          users: [
            {
              account: candidate.account,
              namespaceId: candidate.namespaceId,
              name: candidate.name,
              avatar: candidate.avatar,
            },
          ],
        })
        .pipe(
          finalize(() =>
            this.inviting.update((ids) => {
              const next = new Set(ids);
              next.delete(key);
              return next;
            }),
          ),
        ),
    ).subscribe({
      next: (res) => {
        if (!this.isCurrent()) return;
        if (res.code !== 0) return this.showBusinessError(res);
        const rejection = res.data?.skipped[0];
        if (rejection) {
          if (
            rejection.reason === 'ALREADY_MEMBER' ||
            rejection.reason === 'ALREADY_INVITED'
          ) {
            this.toast.warn(
              this.transloco.translate(
                rejection.reason === 'ALREADY_MEMBER'
                  ? 'group.alreadyMember'
                  : 'group.invitedStatus',
              ),
            );
          } else {
            this.showBusinessError(rejection);
          }
          return;
        }
        if (!res.data?.invited.length) {
          this.toast.warn(this.transloco.translate('group.inviteUnavailable'));
          return;
        }
        // TODO: Add the invitation only from committed request observation,
        // not a command-side synthetic row or compensating refresh.
      },
      error: () => {
        if (this.isCurrent()) this.showNetworkError();
      },
    });
  }

  applicationStatusKey(status: RequestRecord['status']): string {
    switch (status) {
      case RequestProjectionStatus.ACCEPTED:
        return 'group.joinRequestAccepted';
      case RequestProjectionStatus.WITHDRAWN:
        return 'friend.revoked';
      case RequestProjectionStatus.REJECTED:
        return 'friend.rejected';
      case RequestProjectionStatus.EXPIRED:
        return 'friend.expired';
      default:
        return 'group.invitationPending';
    }
  }

  requestStatusKey(status: RequestRecord['status']): string {
    return this.applicationStatusKey(status);
  }

  candidateActionKey(candidate: User): string {
    if (this.inviting().has(this.candidateKey(candidate)))
      return 'group.inviting';
    const state = this.invitationState(candidate);
    if (state === 'INVITED') return 'group.invitedStatus';
    return 'group.inviteAction';
  }

  ngOnDestroy(): void {
    this.lookup.cancel();
  }

  private loadRequests(kind: RequestListKind, append: boolean): void {
    const groupId = this.groupThreadId;
    if (!this.isCurrent() || groupId === undefined) return;
    const loading =
      kind === 'INVITATION'
        ? this.loadingInvitations
        : this.loadingApplications;
    const hasMore =
      kind === 'INVITATION'
        ? this.invitationsHasMore
        : this.applicationsHasMore;
    const error =
      kind === 'INVITATION' ? this.invitationsError : this.applicationsError;
    if (loading() || (append && !hasMore())) return;
    loading.set(true);
    error.set(false);
    const before =
      kind === 'INVITATION' ? this.invitationBefore : this.applicationBefore;
    const params = { groupId, before: append ? before : undefined, take: 20 };
    this.scoped(
      kind === 'INVITATION'
        ? this.groups.queryInvitations(params)
        : this.groups.queryJoinRequests(params),
    )
      .pipe(finalize(() => loading.set(false)))
      .subscribe({
        next: (res) => {
          if (res.code !== 0 || !res.data) {
            error.set(true);
            return this.showBusinessError(res);
          }
          this.loadedTabs.add(kind);
          const target =
            kind === 'INVITATION' ? this.invitations : this.applications;
          target.update((rows) =>
            mergeGroupJoinRequestPage(append ? rows : [], res.data!.items),
          );
          if (kind === 'INVITATION') {
            this.invitationBefore = res.data.before ?? undefined;
            this.invitationsHasMore.set(res.data.hasMore);
          } else {
            this.applicationBefore = res.data.before ?? undefined;
            this.applicationsHasMore.set(res.data.hasMore);
            if (!append && res.data.joinRequestEndFeedId > 0)
              this.markApplicationsRead(res.data.joinRequestEndFeedId);
          }
        },
        error: () => {
          if (this.isCurrent()) {
            error.set(true);
            this.showNetworkError();
          }
        },
      });
  }

  private markApplicationsRead(joinRequestReadFeedId: number): void {
    const threadId = this.groupThreadId;
    const thread = this.conversations
      .items()
      .find((item) => item.threadId === threadId);
    if (
      !this.isCurrent() ||
      threadId === undefined ||
      !thread ||
      !hasUnreadGroupJoinRequests(thread)
    )
      return;
    this.scoped(
      this.groups.markJoinRequestsRead({
        groupId: threadId,
        joinRequestReadFeedId,
      }),
    ).subscribe({
      next: (result) => {
        if (!this.isCurrent()) return;
        if (result.code !== 0) this.showBusinessError(result);
        // TODO: Read markers must arrive through committed conversation facts.
      },
      error: () => {
        if (this.isCurrent()) this.showNetworkError();
      },
    });
  }

  private addActing(id: string): void {
    this.acting.update((ids) => new Set(ids).add(id));
  }
  private removeActing(id: string): void {
    this.acting.update((ids) => {
      const next = new Set(ids);
      next.delete(id);
      return next;
    });
  }
  private showBusinessError(res: {
    code: number;
    message: string;
    messageKey?: string;
  }): void {
    this.toast.warn(translateBizResult(res, this.transloco));
  }
  private showNetworkError(): void {
    this.toast.warn(this.transloco.translate('errors.networkError'));
  }
}
