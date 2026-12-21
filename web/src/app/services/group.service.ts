import { injectPlatform } from './platform-bridge';
import { parseRequestSnapshot } from '../../../../shared/request-snapshot';
import { avatarBlobDataUrl } from './profile-avatar-bytes';
import type {
  GroupRequestPage,
  RequestDecisionResult,
} from '../../../../shared/relationship-request';
import { Injectable, inject } from '@angular/core';
import { Observable, defer, forkJoin, map, of, switchMap } from 'rxjs';
import { BusinessHttp } from './business-http';
import { apiPrefix } from './constants';
import { StandardResponse } from './model';

type MembershipIntentResult =
  | { status: 'APPLIED' }
  | {
      status: 'NO_OP';
      reason: 'ALREADY_MEMBER' | 'ALREADY_REVOKED' | 'ALREADY_SATISFIED';
    };

type GroupRosterRoleResult =
  | { status: 'APPLIED' }
  | { status: 'NO_OP'; reason: 'ROLE_UNCHANGED' }
  | { status: 'REJECTED'; reason: string };

@Injectable({
  providedIn: 'root',
})
export class GroupService {
  private readonly platform = injectPlatform();
  private readonly http = inject(BusinessHttp);

  /** Group editing owns this upload; the form retains only its preview resource.
   * Native typed group operations remain pending; this is the HTTP adapter. */
  uploadAvatar(file: File) {
    return this.http.withWork((http) => {
      const body = new FormData();
      body.append('file', file);
      return http.post<StandardResponse<{ avatar: string }>>(
        `${apiPrefix()}/upload/avatar`,
        body,
      );
    });
  }

  setAnnouncement(groupId: number, text: string | null) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<{ feedId: number }>>(
        `${apiPrefix()}/group/announcement/set`,
        { groupId, text },
      ),
    );
  }

  markAnnouncementRead(groupId: number, announcementFeedId: number) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<{ announcementReadFeedId: number }>>(
        `${apiPrefix()}/group/announcement/read`,
        { groupId, announcementFeedId },
      ),
    );
  }

  /** Invite each target through the manager-authored membership transaction. */
  inviteUsers(params: {
    users: {
      account: string;
      namespaceId: number;
      name: string;
      avatar?: string | null;
    }[];
    groupId: number;
  }) {
    return this.http.withWork((http) => {
      const preparation = params.users.map((user) => {
        const { account, namespaceId, name, avatar } = user;
        const bytes =
          !avatar || avatar.startsWith('data:')
            ? of(avatar || null)
            : http
                .blob(this.platform.mediaUrl.assetUrl(avatar))
                .pipe(
                  switchMap((blob) => defer(() => avatarBlobDataUrl(blob))),
                );
        return bytes.pipe(
          map((value) => ({
            account,
            namespaceId,
            snapshot: parseRequestSnapshot({
              displayName: name,
              avatar: value,
            }),
          })),
        );
      });
      return (preparation.length ? forkJoin(preparation) : of([])).pipe(
        switchMap((users) =>
          http.post<
            StandardResponse<{
              invited: { account: string; namespaceId: number }[];
              skipped: Array<{
                account: string;
                namespaceId: number;
                reason: string;
                code: number;
                message: string;
              }>;
            }>
          >(`${apiPrefix()}/group/invite`, { groupId: params.groupId, users }),
        ),
      );
    });
  }

  leaveGroup(params: { groupId: number }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<MembershipIntentResult>>(
        `${apiPrefix()}/group/leave`,
        params,
      ),
    );
  }

  dissolveGroup(params: { groupId: number }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<{ taskId: string; status: 'PENDING' }>>(
        `${apiPrefix()}/group/dissolve`,
        params,
      ),
    );
  }

  kickMember(params: {
    groupId: number;
    account: string;
    namespaceId: number;
  }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<MembershipIntentResult>>(
        `${apiPrefix()}/group/kick`,
        params,
      ),
    );
  }

  transferOwnership(params: {
    groupId: number;
    account: string;
    namespaceId: number;
  }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<GroupRosterRoleResult>>(
        `${apiPrefix()}/group/transfer`,
        params,
      ),
    );
  }

  /** role is ADMIN or MEMBER; ownership changes use transferOwnership. */
  setRole(params: {
    groupId: number;
    account: string;
    namespaceId: number;
    role: 'ADMIN' | 'MEMBER';
  }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<GroupRosterRoleResult>>(
        `${apiPrefix()}/group/set-role`,
        params,
      ),
    );
  }

  updateGroup(params: {
    groupId: number;
    name?: string;
    description?: string;
    avatar?: string;
  }): Observable<StandardResponse> {
    return this.http.withWork((http) =>
      http.post<StandardResponse>(`${apiPrefix()}/group/update`, params),
    );
  }

  queryJoinRequests(params: {
    groupId: number;
    before?: string;
    take?: number;
  }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<GroupRequestPage>>(
        `${apiPrefix()}/group/join-requests`,
        params,
      ),
    );
  }

  queryInvitations(params: {
    groupId: number;
    before?: string;
    take?: number;
  }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<GroupRequestPage>>(
        `${apiPrefix()}/group/invitations`,
        params,
      ),
    );
  }

  markJoinRequestsRead(params: {
    groupId: number;
    joinRequestReadFeedId: number;
  }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse>(
        `${apiPrefix()}/group/join-requests/read`,
        params,
      ),
    );
  }

  acceptJoinRequest(params: { groupId: number; requestId: string }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<RequestDecisionResult>>(
        `${apiPrefix()}/group/join-request/accept`,
        params,
      ),
    );
  }

  rejectJoinRequest(params: { groupId: number; requestId: string }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<RequestDecisionResult>>(
        `${apiPrefix()}/group/join-request/reject`,
        params,
      ),
    );
  }

  revokeInvitation(params: { groupId: number; requestId: string }) {
    return this.http.withWork((http) =>
      http.post<StandardResponse<RequestDecisionResult>>(
        `${apiPrefix()}/group/invitation/revoke`,
        params,
      ),
    );
  }
}
