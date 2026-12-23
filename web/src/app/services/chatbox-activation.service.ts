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

// TODO: Derive effective thread focus separately from activation using host
// foreground/focus facts. Browser facts already exist in ForegroundPresentation;
// reuse that observer, not duplicate document/window listeners. Keep native host
// facts sourced from Rust rather than treating webview focus as app focus. Web
// combines app-focus facts with active Chatbox identity into one focusedThread
// projection and publishes that result to Rust. Native delivery validates session/
// generation and current lifecycle safety; do not keep route-based selection writers.
// Backgrounding clears focus, not active identity. Only
// focused thread suppresses notifications and is eligible to follow new messages;
// actual atBottom remains applied geometry + noNewer, not focus or follow policy.
// Composer session consumes effective focus/availability transitions and saves on
// blur before context release. Do not add draft writes to activation registration.
// Native adapters report lifecycle facts; Rust owns lifecycle observation and
// delivery safety, while Web composes the final focused thread for this UI.
// TODO: Replace the removed desktop-only ActiveThreadPresentation bridge with one
// focusedThread publisher. Capture account/session and monotonically ordered focus
// revisions so late IPC cannot restore an old thread after blur or teardown. Clear
// on app-data abort even after normal admission closes; report IPC failures without
// blocking synchronous navigation. Android terminal clearing remains transitional.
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
