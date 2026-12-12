import { signal } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

/** Conversation identity and cancellation shared by one-shot bound capabilities.
 * Each capability owns its subscriptions and releases them on this signal's abort.
 * Foreground changes do not end the binding or control workspace animations. */
/** TODO: This is the legacy ordinary-conversation binding, not the generic host
 * contract. Move thread identity into conversation-scene configuration and migrate
 * composer/read/send consumers together. Host binding keeps only cancellation;
 * do not replace threadId with an optional field or a sentinel for other scenes. */
export interface ChatSurfaceBinding {
  readonly threadId: number;
  readonly signal: AbortSignal;
}

export type ChatSurfaceState =
  | { readonly phase: 'unbound' | 'destroyed' }
  | {
      readonly phase: 'bound';
      readonly binding: ChatSurfaceBinding;
    };

/** Synchronous lifecycle authority. Loading/presentation belong to the message
 * surface. Cancellation and unbind delivery must never be deferred. */
export class ChatSurfaceLifecycle {
  private readonly value = signal<ChatSurfaceState>({ phase: 'unbound' });
  readonly state = this.value.asReadonly();
  private readonly changes = new BehaviorSubject<ChatSurfaceState>(
    this.value(),
  );
  readonly state$ = this.changes.asObservable();
  private abort?: AbortController;

  get binding(): ChatSurfaceBinding | undefined {
    const state = this.value();
    return state.phase === 'bound' ? state.binding : undefined;
  }

  bind(threadId: number): ChatSurfaceBinding {
    if (this.value().phase !== 'unbound')
      throw new Error('chat surface is not unbound');
    this.abort = new AbortController();
    const binding = { threadId, signal: this.abort.signal };
    this.publish({ phase: 'bound', binding });
    return binding;
  }

  unbind(): void {
    if (this.value().phase !== 'bound') return;
    const abort = this.abort;
    this.abort = undefined;
    this.value.set({ phase: 'unbound' });
    try {
      abort?.abort();
    } finally {
      this.changes.next(this.value());
    }
  }

  destroy(): void {
    if (this.value().phase === 'destroyed') return;
    try {
      this.unbind();
    } finally {
      this.publish({ phase: 'destroyed' });
      this.changes.complete();
    }
  }

  private publish(state: ChatSurfaceState): void {
    this.value.set(state);
    this.changes.next(state);
  }
}
