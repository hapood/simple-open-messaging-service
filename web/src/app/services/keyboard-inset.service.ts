import {
  DestroyRef,
  computed,
  inject,
  Injectable,
} from '@angular/core';
import { PLATFORM } from './platform-bridge';

/**
 * The single source of soft-keyboard (IME) occlusion height for the whole app.
 *
 * Android reports effective panel coverage intersected with the native WebView bounds
 * via the `native-viewport-observation` Tauri event.
 * Browser-backed hosts emit no observations: their viewport layout already handles keyboard movement.
 */
@Injectable({ providedIn: 'root' })
export class KeyboardInsetService {
  private readonly keyboard = inject(PLATFORM).keyboard;
  /** Every host observation, delivered synchronously without signal coalescing. */
  readonly observations = this.keyboard.observations;
  /** Current keyboard occlusion height (CSS px, 0 when closed). */
  readonly inset = this.keyboard.inset;
  /** Keyboard-open event, derived from occlusion on every host. */
  readonly open = computed(() => this.inset() > 0);

  constructor() {
    this.keyboard.start();
    inject(DestroyRef).onDestroy(() => this.keyboard.stop());
  }
}
