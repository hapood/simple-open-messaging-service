import type { AvatarSource } from '../../components/user-avatar/avatar-source';

/** Display facts supplied by the composer host, not resolved by the kernel. */
export interface SendActivitySender {
  readonly name: string;
  readonly avatar: AvatarSource;
}

/** Task identity prevents an earlier completion from clearing a later send. */
export interface SendActivitySelfPresentation {
  readonly visible: boolean;
  readonly status: 'normal' | 'mixed' | 'failed';
}

export type SendActivityChange =
  | {
      readonly kind: 'self-presentation';
      readonly presentation: SendActivitySelfPresentation;
    }
  | {
      readonly kind: 'sending';
      readonly clientMessageId: string;
      readonly sender: SendActivitySender;
    }
  | {
      readonly kind: 'confirmed';
      readonly clientMessageId: string;
      readonly seq: number;
      readonly sender: SendActivitySender;
    }
  | {
      readonly kind: 'settled';
      readonly clientMessageId: string;
    };

export interface SendActivityState {
  readonly self: SendActivitySelfPresentation;
  readonly activities: readonly Extract<SendActivityChange, { kind: 'sending' | 'confirmed' }>[];
}

/**
 * Reduce pending display state only; the caller separately requests publication.
 * Consume task facts from the existing outbox-backed composer, never execute or
 * retry tasks here. Do not inspect, insert, remove or transform message Entries.
 * Preserve concurrent task identities and confirmed sequence facts until an
 * explicit settlement. Failure/cancellation settlement belongs to the producer.
 * Publish state only within the kernel's synchronous render transaction.
 */
export function reduceSendActivity(
  state: SendActivityState,
  change: SendActivityChange,
): SendActivityState {
  if (change.kind === 'self-presentation') {
    if (state.self.visible === change.presentation.visible &&
        state.self.status === change.presentation.status) return state;
    return { ...state, self: change.presentation };
  }
  const index = state.activities.findIndex(
    (activity) => activity.clientMessageId === change.clientMessageId,
  );
  if (change.kind === 'settled') {
    if (index < 0) return state;
    return {
      ...state,
      activities: state.activities.filter((_, position) => position !== index),
    };
  }
  if (index < 0) return { ...state, activities: [...state.activities, change] };
  const previous = state.activities[index];
  if (previous === change) return state;
  const activities = [...state.activities];
  activities[index] = change;
  return { ...state, activities };
}
