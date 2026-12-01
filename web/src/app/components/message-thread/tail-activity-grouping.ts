import type { ThreadAuthor } from '../../../../../shared/thread-author';
import { messageCreatorKey } from '../../services/model';
import type { ChatItemData } from '../message-cards/chat-item';

export interface TailActivityGrouping {
  hasPreviousMessage: boolean;
  selfContinuation: boolean;
  peerContinuation: boolean;
}

export function tailActivityGrouping(
  data: ChatItemData,
  primary: ThreadAuthor | null,
): TailActivityGrouping {
  const hasPreviousMessage = data.type === 'msg';
  const textMessage = data.type === 'msg' && data.contentType === 'PURE_TEXT';
  return {
    hasPreviousMessage,
    selfContinuation: textMessage && data.isSelf,
    peerContinuation:
      textMessage &&
      !data.isSelf &&
      primary !== null &&
      data.creator === messageCreatorKey(primary),
  };
}
