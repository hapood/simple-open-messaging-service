import { injectPlatform } from '../platform-bridge';
import { BusinessHttp, type BusinessHttpRequest } from '../business-http';
import { Injectable, inject } from '@angular/core';
import { defer, map, Observable, of, switchMap } from 'rxjs';
import type { RequestSnapshot } from '../../../../../shared/request-snapshot';
import { avatarProfileDemand } from '../avatar-profile-ref';
import { avatarBlobDataUrl } from '../profile-avatar-bytes';
import { ProfileRepository } from '../profile-store.service';
import type { InviteSubject } from '../model';

import { apiPrefix } from '../constants';
import type { StandardResponse } from '../model';
import type {
  CreateGroupParams, CreateGroupResponse, DecisionResponse, RelationshipCommands,
  RelationshipCommandResult, RelationshipRequestParams, RequestDecisionParams,
  RequestRelationshipResponse, RevokeParams,
} from './commands';

/** Browser implementation. Public operations bind their entire chain through
 * BusinessHttp; transport interceptors do not own work lifetimes. */
@Injectable({ providedIn: 'root' })
export class WebRelationshipCommands implements RelationshipCommands {
  private readonly platform = injectPlatform();
  private readonly http = inject(BusinessHttp);
  private readonly profiles = inject(ProfileRepository);

  revokeRelationship(params: RevokeParams): Observable<StandardResponse<RelationshipCommandResult>> {
    return this.http.withWork(http => http.post<StandardResponse<RelationshipCommandResult>>(`${apiPrefix()}/relationship/revoke`, params));
  }

  createGroup(params: CreateGroupParams): Observable<CreateGroupResponse> {
    return this.http.withWork(http => http.post<CreateGroupResponse>(`${apiPrefix()}/group/create`, params));
  }

  requestRelationship(params: RelationshipRequestParams): Observable<RequestRelationshipResponse> {
    return this.http.withWork(http => {
      const { target, note } = params;
      return this.requestSnapshot(target, http).pipe(
        switchMap((snapshot) => http.post<RequestRelationshipResponse>(
          `${apiPrefix()}/relationship/request`,
          {
            account: target.account,
            namespaceId: target.namespaceId,
            snapshot,
            note: note?.trim().slice(0, 255),
          },
        )),
      );
    });
  }

  /** Resolve send-time presentation without turning HTTP or profile watches into
   * detached Promises. Unsubscription releases only this profile consumer.
   * Blob conversion itself is not cancellable; its late value cannot submit. */
  private requestSnapshot(target: InviteSubject, http: BusinessHttpRequest): Observable<RequestSnapshot> {
    return defer(() => {
      if ('profile' in target) {
        const demand = avatarProfileDemand(target.profile);
        if (!demand) throw new Error('Invitation requires a published profile');
        return this.profiles.resolve(demand).pipe(
          switchMap((profile) => {
            const avatar: Observable<string | null> = profile.avatarBlob
              ? defer(() => avatarBlobDataUrl(profile.avatarBlob!))
              : of(null);
            return avatar.pipe(map((value) => ({ displayName: profile.name, avatar: value })));
          }),
        );
      }

      const avatar = target.avatar || null;
      if (!avatar || avatar.startsWith('data:')) {
        return of({ displayName: target.name, avatar });
      }
      return http.blob(this.platform.mediaUrl.assetUrl(avatar)).pipe(
        switchMap((blob) => avatarBlobDataUrl(blob)),
        map((value) => ({ displayName: target.name, avatar: value })),
      );
    });
  }

  acceptRelationship(params: RequestDecisionParams): Observable<DecisionResponse> {
    return this.http.withWork(http => http.post<DecisionResponse>(`${apiPrefix()}/relationship/accept`, params));
  }

  rejectRelationshipRequest(params: RequestDecisionParams): Observable<DecisionResponse> {
    return this.http.withWork(http => http.post<DecisionResponse>(`${apiPrefix()}/relationship/requests/reject`, params));
  }

  withdrawRelationshipRequest(params: RequestDecisionParams): Observable<DecisionResponse> {
    return this.http.withWork(http => http.post<DecisionResponse>(`${apiPrefix()}/relationship/requests/withdraw`, params));
  }

  // TODO: Preserve server-owned round identity and idempotency across retries.
  // The initiation endpoint also accepts group applications; do not use a local
  // inbox scan as an admission precondition or infer friendship from acceptance.
  // Query/notification migration must preserve the mixed personal-request pipeline.
}
