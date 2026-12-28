import { computed, Injectable, signal, type Signal } from '@angular/core';

export type ChatboxActiveInfo =
  | { readonly kind: 'chat'; readonly threadId: number }
  | { readonly kind: 'forward'; readonly bundleId: string }
  | { readonly kind: 'quote-chain'; readonly threadId: number; readonly seq: number }
  | { readonly kind: 'advanced-search' };

export interface ChatboxActivationRegistration {
  readonly info: Signal<ChatboxActiveInfo | null>;
  readonly active: Signal<boolean>;
  activate(): void;
  deactivate(): void;
  release(): void;
}

// Notification hosts query activeThreadId at delivery, never cache a route or
// infer focus from pinning. Backgrounding clears host focus, not active identity.
// TODO: Reuse host focus for follow eligibility and Composer blur before release.
// Do not add draft writes to activation registration.
/** Activation owns references only. Hosts derive info from their current binding. */
@Injectable({ providedIn: 'root' })
export class ChatboxActivationService {
  private readonly current = signal<Signal<ChatboxActiveInfo | null> | null>(null);
  readonly active = this.current.asReadonly();
  readonly info = computed(() => this.active()?.() ?? null);
  readonly activeThreadId = computed(() => {
    const info = this.info();
    return info?.kind === 'chat' ? info.threadId : undefined;
  });

  register(info: Signal<ChatboxActiveInfo | null>): ChatboxActivationRegistration {
    let released = false;
    const deactivate = () => {
      if (this.current() === info) this.current.set(null);
    };
    return {
      info,
      active: computed(() => this.current() === info),
      activate: () => {
        // No comparison with the previous owner; release remains terminal.
        if (!released) this.current.set(info);
      },
      deactivate,
      release: () => {
        if (released) return;
        released = true;
        deactivate();
      },
    };
  }
}
