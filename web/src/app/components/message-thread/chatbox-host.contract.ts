import type { Signal } from '@angular/core';
import type { ChatboxActiveInfo } from '../../services/chatbox-activation.service';

/** Workspace owns placement and focus. Each host owns its binding and rendering. */
export interface ChatboxHostRef {
  readonly kind: ChatboxActiveInfo['kind'];
  /** Stable across conversation rebinds; abort releases the owning pane. */
  readonly lifetime: AbortSignal;
  readonly info: Signal<ChatboxActiveInfo | null>;
  /** Global focus is independent of visibility and rendering. */
  readonly active: Signal<boolean>;
  readonly show: Signal<boolean>;
  readonly idle: Signal<boolean>;
  /** Idle suspends work even when visible. Hiding alone does not end a binding. */
  setPresentation(show: boolean, idle: boolean): void;
  /** Only new opens wait for a presentable frame. Mounted tabs switch synchronously. */
  prepareFrame(signal: AbortSignal, ready: () => void): void;
  /** Top dialog first, then local interaction state. True consumes this Back. */
  handleBack(): boolean;
  activate(): void;
  deactivate(): void;
  /** Terminal, idempotent cleanup, including activation registration release. */
  destroy(): void;
}
