import { DOCUMENT } from '@angular/common';
import { DestroyRef, effect, inject, Injectable } from '@angular/core';
import { KeyboardInsetService } from './keyboard-inset.service';
import { NativeComposerGeometryService } from './composer/native-composer-geometry.service';
import { PLATFORM } from './platform-bridge';

/** Owns global Snackbar positioning independently of the feedback producer and current route. */
@Injectable({ providedIn: 'root' })
export class SnackbarGeometryService {
  private readonly keyboard = inject(KeyboardInsetService);
  private readonly composer = inject(NativeComposerGeometryService);
  private readonly document = inject(DOCUMENT);

  constructor() {
    // The edge-to-edge WebView needs explicit keyboard compensation; browser overlays already follow the
    // visible viewport and keep their CSS composer/safe-area fallback.
    if (inject(PLATFORM).kind !== 'android') return;
    const style = this.document.documentElement.style;
    effect(() => {
      const active = this.composer.active();
      const inset = this.keyboard.inset();
      const composerHeight = this.composer.composerHeight();
      // Until native layout is measured, retain the CSS presentation fallback rather than invent facts.
      let occupied = inset;
      if (active) {
        if (composerHeight === null) {
          style.removeProperty('--soms-snackbar-bottom-offset');
          return;
        }
        // Native geometry includes either the system IME or its emoji replacement; never add both.
        occupied = composerHeight + inset;
      }
      style.setProperty(
        '--soms-snackbar-bottom-offset',
        `calc(${occupied}px + var(--soms-safe-bottom, 0px))`,
      );
    });
    inject(DestroyRef).onDestroy(() => {
      style.removeProperty('--soms-snackbar-bottom-offset');
    });
  }
}
