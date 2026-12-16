import type { Observable } from 'rxjs';
import type { ThreadAliasApplied } from '../../../../../shared/thread-attention';
import type { StandardResponse } from '../model';

export type AliasParams = { threadId: number; alias?: string };
export type ReadParams = { threadId: number; localReadHwm: number };
export type BlockParams = { threadId: number; blocked: boolean };
export type MuteParams = { threadId: number; muted: boolean };
export type PinParams = { threadId: number; pinned: boolean };
export type ReadResult =
  | { status: 'APPLIED'; lastReadSeq: number }
  | { status: 'REJECTED'; reason: string };

/** Platform business contract. Implementations own work lifetime admission;
 * callers neither select a platform nor manage login signals. */
export interface ConversationCommands {
  setAlias(params: AliasParams): Observable<StandardResponse<ThreadAliasApplied>>;
  markRead(params: ReadParams): Observable<StandardResponse<ReadResult>>;
  setBlocked(params: BlockParams): Observable<StandardResponse>;
  setMuted(params: MuteParams): Observable<StandardResponse>;
  setPinned(params: PinParams): Observable<StandardResponse>;
}
