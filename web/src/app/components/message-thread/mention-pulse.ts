import type { MessageEntry } from '../../lib/chat-box/chatbox-entry.contract';
import {
  toRenderMessageEntities,
  type MentionIdentity,
} from '../../lib/message-entity';

/** Replay the visibility cue for the preview viewer, matching exact identities. */
export function pulseVisibleMention(
  entry: MessageEntry,
  host: HTMLElement,
  viewer: MentionIdentity = { account: 'you', namespaceId: 0 },
): () => void {
  const { message, view } = entry;
  if (message.contentType !== 'PURE_TEXT' || view.isSelf) return () => {};
  const { mentionState } = toRenderMessageEntities(
    message.content?.text ?? '',
    viewer,
  );
  if (mentionState === 'none') return () => {};
  const me = mentionState === 'me';
  const className = me ? 'cb-mention-me-pulse' : 'cb-mention-all-pulse';
  const animationName = me ? 'mention-me-visible' : 'mention-all-visible';
  host.classList.remove(className);
  void host.offsetWidth;
  host.classList.add(className);
  const cleanup = () => {
    clearTimeout(timer);
    host.removeEventListener('animationend', onEnd);
    host.classList.remove(className);
  };
  const onEnd = (event: AnimationEvent) => {
    if (event.animationName === animationName) cleanup();
  };
  const timer = setTimeout(cleanup, 1600);
  host.addEventListener('animationend', onEnd);
  return cleanup;
}
