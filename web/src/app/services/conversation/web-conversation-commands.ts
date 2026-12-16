import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { BusinessHttp } from '../business-http';
import { apiPrefix } from '../constants';
import type { StandardResponse } from '../model';
import type { ThreadAliasApplied } from '../../../../../shared/thread-attention';
import type { AliasParams, BlockParams, ConversationCommands, MuteParams, PinParams, ReadParams, ReadResult } from './commands';

/** Browser business admission. Each public operation binds work on subscription
 * through BusinessHttp, without response-time generation checks. */
@Injectable({ providedIn: 'root' })
export class WebConversationCommands implements ConversationCommands {
  private readonly http = inject(BusinessHttp);

  setAlias(params: AliasParams): Observable<StandardResponse<ThreadAliasApplied>> {
    // TODO: Define cross-editor write ordering without a detached Promise queue.
    // UI admission prevents overlapping saves within an editor, not across editors.
    return this.http.withWork(http => http.post<StandardResponse<ThreadAliasApplied>>(
      `${apiPrefix()}/thread/set-alias`, { ...params, alias: params.alias?.trim() },
    ));
  }
  markRead(params: ReadParams): Observable<StandardResponse<ReadResult>> {
    return this.http.withWork(http => http.post<StandardResponse<ReadResult>>(`${apiPrefix()}/thread/mark-read`, params));
  }
  setBlocked(params: BlockParams): Observable<StandardResponse> {
    return this.http.withWork(http => http.post<StandardResponse>(`${apiPrefix()}/thread/set-blocked`, params));
  }
  setMuted(params: MuteParams): Observable<StandardResponse> {
    return this.http.withWork(http => http.post<StandardResponse>(`${apiPrefix()}/thread/set-muted`, params));
  }
  setPinned(params: PinParams): Observable<StandardResponse> {
    return this.http.withWork(http => http.post<StandardResponse>(`${apiPrefix()}/thread/set-pinned`, params));
  }
}
