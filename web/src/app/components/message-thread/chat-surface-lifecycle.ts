import { signal } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import type { WorkspaceTabContent } from '../../services/workspace-tab';

export type ConversationBindingInput = Extract<WorkspaceTabContent, { kind: 'chat' }>;

export function normalizeReadSeq(seq: number | null | undefined): number {
  if (seq != null) return seq;
  console.warn('Missing conversation readSeq; using 0');
  return 0;
}

/** Conversation identity and cancellation shared by one-shot bound capabilities.
 * Each capability owns its subscriptions and releases them on this signal's abort.
 * Foreground changes do not end the binding or control workspace animations. */
/** Conversation-only binding. Search/forward own their distinct content inputs;
 * no generic scene layer or optional thread identity belongs here. */
export interface ChatSurfaceBinding {
  readonly threadId: number;
  /** Captured on bind; live read acknowledgements never rewrite this value. */
  readonly initialReadSeq: number;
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

  bind(input: ConversationBindingInput): ChatSurfaceBinding {
    if (this.value().phase !== 'unbound')
      throw new Error('chat surface is not unbound');
    this.abort = new AbortController();
    const binding: ChatSurfaceBinding = {
      threadId: input.threadId,
      initialReadSeq: normalizeReadSeq(input.readSeq),
      signal: this.abort.signal,
    };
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
