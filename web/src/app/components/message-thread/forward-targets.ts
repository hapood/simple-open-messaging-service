import type { Observable } from 'rxjs';
import type { MessageTombs } from '../message-cards/message-entry.directive';
import type { SourceMessage } from './source-message';

export interface ForwardTargets {
  readonly threadId: number;
  readonly seqs: readonly number[];
  readonly tombs: Observable<MessageTombs>;
  readonly signal: AbortSignal;
  read(signal: AbortSignal): Promise<readonly SourceMessage[]>;
}
