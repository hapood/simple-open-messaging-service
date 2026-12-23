import { computed, type Signal } from '@angular/core';
import type { AvatarSource } from '../user-avatar/avatar-source';
import type { AvatarView } from '../user-avatar/avatar-view';
import { avatarColorKey } from '../user-avatar/avatar-source';
import { UserAvatarType } from '../user-avatar/model';

export type SenderDisplayContext = 'direct' | 'group' | 'forward';

// TODO: Consume transform-owned avatar visibility, including its applied preference.
// Do not subscribe to settings here: a loader-only transform must not expose a
// pending ordinary preference change. Retain sender resolution independently of
// visibility while migrating the legacy head-based inputs.
/** Content-independent policy: grouping affects visibility, never the selected sender data. */
export function senderRowLayout(
  context: SenderDisplayContext,
  self: boolean,
  head: boolean,
) {
  return {
    side: self ? ('self' as const) : ('other' as const),
    showAvatar: head,
    showName: head && !self && context !== 'direct',
  };
}

export interface SenderPresentationInput {
  readonly name: string;
  readonly isSelf: boolean;
  readonly senderDisplayContext?: SenderDisplayContext;
  readonly sender?: AvatarSource;
}

export function messageSenderPresentation(
  data: Signal<SenderPresentationInput>,
  head: Signal<boolean>,
  resolved: Signal<AvatarView | undefined>,
) {
  const layout = computed(() =>
    senderRowLayout(
      data().senderDisplayContext ?? 'direct',
      data().isSelf,
      head(),
    ),
  );
  const avatar = computed<AvatarView>(() => {
    const view = resolved();
    if (view) return view;
    const sender = data().sender;
    return {
      name: data().name,
      imageUrl: sender && 'imageUrl' in sender ? sender.imageUrl : null,
      type: data().isSelf ? UserAvatarType.SELF : UserAvatarType.OTHER,
      colorKey:
        sender && sender.kind !== 'forward'
          ? avatarColorKey(sender)
          : undefined,
    };
  });
  return {
    side: computed(() => layout().side),
    showAvatar: computed(() => layout().showAvatar),
    showName: computed(() => layout().showName),
    name: computed(() => avatar().name),
    avatar,
  };
}
