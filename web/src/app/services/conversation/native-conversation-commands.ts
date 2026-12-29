import { defer, Observable, throwError } from 'rxjs';
import { inject, Injectable } from '@angular/core';
import { tauriInvoke } from '../platform/internal/native-ipc';
import { SessionLifecycleService } from '../session-lifecycle.service';
import { abortWork } from '../session/abort-work';
import { SessionSupersededError } from '../session/session-identity';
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
  private readonly lifecycle = inject(SessionLifecycleService);

  markRead({ threadId, localReadHwm }: ReadParams): Observable<StandardResponse<ReadResult>> {
    return defer(() => {
      const { sessionId, signal } = this.lifecycle.capture();
      if (!sessionId) throw new SessionSupersededError();
      return defer(() => tauriInvoke<StandardResponse<ReadResult>>('native_mark_thread_read', {
        sessionUuid: sessionId, threadId, localReadHwm,
      })).pipe(abortWork(signal));
    });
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
