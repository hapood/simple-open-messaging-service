import { Observable, throwError } from 'rxjs';
import { Injectable } from '@angular/core';
import type { ThreadAliasApplied } from '../../../../../shared/thread-attention';
import type { StandardResponse } from '../model';
import type { AliasParams, BlockParams, ConversationCommands, MuteParams, PinParams, ReadParams, ReadResult } from './commands';

/** Rust must own each full business operation and capture its work lifetime.
 * TODO: Connect typed RPC invocation references with cancellation propagation.
 * Never substitute generic HTTP RPC for a missing native business implementation. */
@Injectable({ providedIn: 'root' })
export class NativeConversationCommands implements ConversationCommands {
  setAlias(_params: AliasParams): Observable<StandardResponse<ThreadAliasApplied>> {
    return throwError(() => new Error('TODO: connect Rust conversation setAlias'));
  }
  markRead(_params: ReadParams): Observable<StandardResponse<ReadResult>> {
    return throwError(() => new Error('TODO: connect Rust conversation markRead'));
  }
  setBlocked(_params: BlockParams): Observable<StandardResponse> {
    return throwError(() => new Error('TODO: connect Rust conversation setBlocked'));
  }
  setMuted(_params: MuteParams): Observable<StandardResponse> {
    return throwError(() => new Error('TODO: connect Rust conversation setMuted'));
  }
  setPinned(_params: PinParams): Observable<StandardResponse> {
    return throwError(() => new Error('TODO: connect Rust conversation setPinned'));
  }
}
