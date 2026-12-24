import type { AvatarSource } from '../../components/user-avatar/avatar-source';

/** Display facts supplied by the composer host, not resolved by the kernel. */
export interface SendActivitySender {
  readonly name: string;
  readonly avatar: AvatarSource;
}

/** Task identity prevents an earlier completion from clearing a later send. */
export interface SendActivitySelfPresentation {
  readonly visible: boolean;
  /** Publication may precede the corresponding committed conversation head. */
  readonly publishedSeq?: number;
  readonly tasksVisible?: boolean;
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

// TODO: Consume these outbox facts within the overall ActivityEntry transform,
// not a separate presentation reducer. Preserve concurrent task identities and
// confirmed seq facts until explicit producer settlement; never execute/retry
// durable tasks here. Task identity prevents stale settlement clearing newer work.
