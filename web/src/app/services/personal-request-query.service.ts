import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  PersonalRequestPage,
  RequestBucket,
  RequestEndpoint,
  RequestKind,
} from '../../../../shared/relationship-request';
import { apiPrefix } from './constants';
import type { StandardResponse } from './model';

/** The server's personal inbox mixes friend requests and group requests.
 * Keep its pagination intact; filtering a page must not redefine its cursor. */
@Injectable({ providedIn: 'root' })
export class PersonalRequestQueryService {
  private readonly http = inject(HttpClient);

  queryRelationshipRequests(params: {
    bucket: RequestBucket;
    before?: string;
    take?: number;
  }) {
    return this.http.post<StandardResponse<PersonalRequestPage>>(
      `${apiPrefix()}/relationship/requests`,
      params,
    );
  }

  /** Search the online window without treating historical terminal rounds as pending. */
  async hasPendingRound(
    bucket: RequestBucket,
    target: RequestEndpoint,
    kind: RequestKind,
  ): Promise<boolean> {
    let before: string | undefined;
    for (;;) {
      const res = await firstValueFrom(
        this.queryRelationshipRequests({ bucket, before, take: 50 }),
      );
      const page = res.data;
      if (res.code !== 0 || !page) throw new Error(res.message);
      if (
        page.items.some((item) => {
          const peer = bucket === 'SENT' ? item.receiver : item.author;
          return (
            item.kind === kind &&
            item.status === 'REQUESTED' &&
            peer.account === target.account &&
            peer.namespaceId === target.namespaceId
          );
        })
      )
        return true;
      if (!page.hasMore) return false;
      if (page.before === null)
        throw new Error('request page has no continuation');
      before = page.before;
    }
  }

  // TODO: Extract the shared incoming head/read capability from UserService with
  // account reset, durable read resubmission and session-generation guards intact.
  // The current protocol has one mixed inbox head, not separate friend/group heads.
  // Do not move account establishment or transport orchestration into this query.
}
