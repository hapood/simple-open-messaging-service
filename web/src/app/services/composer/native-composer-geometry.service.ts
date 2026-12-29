import {
  DestroyRef,
  inject,
  Injectable,
  signal,
  type Signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { COMPOSER_ADAPTER } from './composer-adapter.provider';

/**
 * Tracks root-scoped native composer overlay visibility and measured CSS height
 * for global floating chrome (snackbar offset and minimized call banner).
 */
@Injectable({ providedIn: 'root' })
export class NativeComposerGeometryService {
  private readonly adapter = inject(COMPOSER_ADAPTER);
  private readonly activeState = signal(false);
  private readonly heightState = signal<number | null>(null);

  readonly active: Signal<boolean> = this.activeState.asReadonly();
  readonly composerHeight: Signal<number | null> =
    this.heightState.asReadonly();

  constructor() {
    if (!this.adapter.usesNativeSurface) return;
    this.adapter.hostEvents$.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event.kind !== 'geometry') return;
      if (
        !Number.isFinite(event.composerHeightPx) ||
        event.composerHeightPx < 0
      ) {
        return;
      }
      const height = Math.trunc(event.composerHeightPx);
      if (height === 0) {
        this.activeState.set(false);
        return;
      }
      this.activeState.set(true);
      this.heightState.set(height);
      if (typeof document !== 'undefined') {
        document.documentElement.style.setProperty(
          '--soms-composer-height',
          `${height}px`,
        );
      }
    });

    inject(DestroyRef).onDestroy(() => {
      if (typeof document !== 'undefined') {
        document.documentElement.style.removeProperty('--soms-composer-height');
      }
    });
  }

  /** Called by ComposerActivation when native surface visibility or binding state changes. */
  setActive(active: boolean, resetHeight = false): void {
    if (!this.adapter.usesNativeSurface) return;
    this.activeState.set(active);
    if (resetHeight) {
      this.heightState.set(0);
      if (typeof document !== 'undefined') {
        document.documentElement.style.setProperty(
          '--soms-composer-height',
          '0px',
        );
      }
    }
  }
}
