import {
  DestroyRef,
  computed,
  inject,
  Injectable,
  signal,
} from '@angular/core';
import { UnsupportedCapabilityError } from './platform/unsupported-capability-error';
import { PLATFORM } from './platform-bridge';


/**
 * The single source of soft-keyboard (IME) occlusion height for the whole app.
 *
 * Android reports effective panel coverage intersected with the native WebView bounds.
 * Browser-backed hosts emit no observations: their viewport layout already handles keyboard movement.
 * Animating observations carry a known native target. Settled observations are direct positions,
 * including legacy measurements; they do not predict an ultimate OS animation endpoint.
 * `inset` and `open` are derived compatibility views; use `observations` for lossless phase delivery.
 */

// Timestamp namespace prevents a page reload from reusing a request id while a native animation from the
// previous JS context is still completing. Millisecond epoch ×1000 remains below Number.MAX_SAFE_INTEGER.
let imeRequestSeq = Date.now() * 1000;

@Injectable({ providedIn: 'root' })
export class KeyboardInsetService {
  private readonly keyboard = inject(PLATFORM).keyboard;
  /** Every host observation, delivered synchronously without signal coalescing. */
  readonly observations = this.keyboard.observations;
  /** Current keyboard occlusion height (CSS px, 0 when closed). */
  readonly inset = this.keyboard.inset;
  /** Keyboard-open event, derived from occlusion on every host. */
  readonly open = computed(() => this.inset() > 0);
  private readonly layoutOverrideState = signal<number | null>(null);
  /** Composer-owned layout override. During an explicit native↔custom keyboard handoff the custom panel
   *  already occupies the keyboard slot, so layout must temporarily follow the override instead. */
  readonly layoutOverride = this.layoutOverrideState.asReadonly();
  private layoutOverrideOwner: object | null = null;

  constructor() {
    // main.ts starts the source before bootstrap. Starting again here is a no-op and covers consumers
    // injected without that entry. Teardown releases what start installed (tests reset; the root
    // singleton never destroys in prod).
    this.keyboard.start();
    inject(DestroyRef).onDestroy(() => this.keyboard.stop());
  }

  /** Ask the host to show or hide its keyboard. The caller must establish/clear DOM focus; actual geometry
   *  is observed asynchronously through `inset`, never inferred from this request succeeding. Hosts whose
   *  keyboard the page cannot command report null. */
  setVisible(visible: boolean): number | null {
    if (typeof window === 'undefined') return null;
    const requestId = ++imeRequestSeq;
    try {
      this.keyboard.setVisible(visible, requestId);
    } catch (error) {
      if (!(error instanceof UnsupportedCapabilityError)) throw error;
      return null;
    }
    return requestId;
  }

  setLayoutOverride(owner: object, value: number | null): void {
    if (value === null) {
      if (this.layoutOverrideOwner !== owner) return;
      this.layoutOverrideOwner = null;
      this.layoutOverrideState.set(null);
      return;
    }
    this.layoutOverrideOwner = owner;
    this.layoutOverrideState.set(Math.max(0, Math.trunc(value)));
  }
}
