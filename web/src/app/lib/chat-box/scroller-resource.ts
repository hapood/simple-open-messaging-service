import { signal } from '@angular/core';
import type { ChatBoxScroller } from './chat-box-scroller';

type ResourceContext =
  | { readonly phase: 'pending'; readonly kernel?: never }
  | { readonly phase: 'initialized'; readonly kernel: ChatBoxScroller };

/** DOM installation is explicit. There is no executable layout owner before
 * installation: the real kernel samples current geometry when installed. */
export class ScrollerResource {
  private readonly state = signal<ResourceContext>({ phase: 'pending' });

  get context(): ResourceContext {
    return this.state();
  }

  install(kernel: ChatBoxScroller): void {
    const previous = this.state();
    if (previous.phase !== 'pending')
      throw new Error(`Cannot initialize ${previous.phase} scroller resource`);
    this.state.set({ phase: 'initialized', kernel });
    // Always sample current DOM, including changes before it existed. An idle
    // kernel retains this request until the panel grants execution permission.
    kernel.viewportChanged();
  }

  viewportChanged(): void {
    const context = this.state();
    if (context.phase === 'initialized') context.kernel.viewportChanged();
  }

  // TODO: Scope installation to one binding, not the reusable Chatbox host.
  // Binding abort owns kernel cancellation; do not add destroy/unbind forwarding
  // or clear the exiting viewport's presentation during binding teardown.
}
