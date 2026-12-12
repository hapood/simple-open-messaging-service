import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import type { RequestSnapshot } from '../../../../shared/request-snapshot';
import type { RequestDecisionResult } from '../../../../shared/relationship-request';
import type { StandardResponse } from './model';
import { apiPrefix } from './constants';

type RequestRelationshipResponse = StandardResponse<
  | { status: 'OK'; threadId?: number }
  | { status: 'REJECTED'; reason: string; threadId?: never }
  | { status: 'APPLIED' }
  | { status: 'NO_OP'; reason: string }
>;

/** Friend-request decisions address a server-owned request round, not a local
 * conversation row. No optimistic relationship state or transport restart. */
@Injectable({ providedIn: 'root' })
export class FriendRequestService {
  private readonly http = inject(HttpClient);

  requestRelationship(params: {
    account: string;
    namespaceId: number;
    snapshot: RequestSnapshot;
    note?: string;
  }) {
    return this.http.post<RequestRelationshipResponse>(
      `${apiPrefix()}/relationship/request`,
      params,
    );
  }

  acceptRelationship(params: { requestId: string }) {
    return this.http.post<StandardResponse<RequestDecisionResult>>(
      `${apiPrefix()}/relationship/accept`,
      params,
    );
  }

  rejectRelationshipRequest(params: { requestId: string }) {
    return this.http.post<StandardResponse<RequestDecisionResult>>(
      `${apiPrefix()}/relationship/requests/reject`,
      params,
    );
  }

  withdrawRelationshipRequest(params: { requestId: string }) {
    return this.http.post<StandardResponse<RequestDecisionResult>>(
      `${apiPrefix()}/relationship/requests/withdraw`,
      params,
    );
  }

  // TODO: Audit existing backend request-round idempotency and conflicting terminal
  // decisions. Keep requestId stable across retries; do not infer friendship from
  // acceptance alone or optimistically mutate the conversation collection.
  // TODO: The initiation endpoint also receives group applications. Define server
  // deduplication and stable retry identity before splitting that command by domain;
  // a client inbox scan must not act as a submission precondition. Busy only guards
  // concurrent UI submissions, not retries after timeouts or reopening the dialog.
  // Migrate query and notification consumers separately after isolating
  // mixed group-request responsibilities in the current personal-request pipeline.
  // Account/session/profile/feed initialization remains outside this capability.
}
