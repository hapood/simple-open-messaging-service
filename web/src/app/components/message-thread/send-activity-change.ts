import type { ChatboxChangeReceiver } from './chatbox-change.contract';
import type { SendActivityChange } from '../../lib/chat-box/send-activity';

/**
 * Host boundary between composer activity notifications and the scroll kernel.
 * TODO: The binding captures SendingTaskPresentation.selectThread(threadId);
 * 3dot consumes its counts directly. Do not mirror business counts in Chatbox or
 * MsgService. Wire only the resulting presentation/geometry change here when the
 * host migrates to the synchronous rendering contract. Do not derive confirmations
 * from dispatch promise resolution: it acknowledges durable admission, not send
 * completion. Preserve the existing failed/mixed presentation and avatar rail:
 * self activity exists when message/upload/failed counts are nonzero; no failures
 * means normal, all message/upload tasks failed means failed, otherwise mixed.
 * Publish activity independently of the last message or current history window.
 * Geometry compensation/animation shares the host render transaction, not an
 * Entry regrouping pass or a second refreshTailPresentation scheduling path.
 * Preserve applicable text-tail continuation visuals using raw author identity;
 * never restore display DTO creator/isSelf fields or make activity an Entry.
 */
export function requestSendActivityChange(
  host: ChatboxChangeReceiver,
  change: SendActivityChange,
): void {
  host.requestChange({ kind: 'activity', change });
}
