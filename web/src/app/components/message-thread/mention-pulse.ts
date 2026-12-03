import type { ChatItemData } from '../message-cards/chat-item';

/** Replay the production visibility cue; return cleanup for hosts with shorter lifetimes. */
export function pulseVisibleMention(
  data: ChatItemData,
  host: HTMLElement,
): () => void {
  if (
    data.type !== 'msg' ||
    data.contentType !== 'PURE_TEXT' ||
    data.isSelf ||
    (data.mentionState !== 'me' && data.mentionState !== 'all')
  )
    return () => {};
  const me = data.mentionState === 'me';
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
