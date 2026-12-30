import { computed, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { BreakpointObserver } from '@angular/cdk/layout';
import { map } from 'rxjs';

// Window-size classes (Material adaptive-layout model), width-only:
//   compact  < 720px  — one column; chat/details are full-screen overlays
//   medium   720–1099 — conversation list + inline chat; no permanent icon rail
//   expanded ≥ 1100px — icon rail + resizable conversation list + inline chat
// Input modality remains independent in InputDeviceService: a touch tablet can use the medium/expanded
// layout while its composer still follows soft-keyboard behavior.
const MEDIUM_QUERY = '(min-width: 720px)';
const EXPANDED_QUERY = '(min-width: 1100px)';

export type LayoutMode = 'compact' | 'medium' | 'expanded';

/**
 * Single source of truth for the LAYOUT axis — the viewport class (one column vs two), pure width. Consumed
 * by the home shell to fork the desktop / mobile view trees.
 *
 * BreakpointObserver watches matchMedia, so device rotation/window resize live-updates the mode and the shell
 * swaps in place. Initial values are synchronous so first paint is correct without a tick.
 */
@Injectable({ providedIn: 'root' })
export class LayoutService {
  private readonly bpObserver = inject(BreakpointObserver);

  readonly isAtLeastMedium = toSignal(
    this.bpObserver.observe(MEDIUM_QUERY).pipe(map(result => result.matches)),
    { initialValue: this.bpObserver.isMatched(MEDIUM_QUERY) },
  );

  readonly isExpanded = toSignal(
    this.bpObserver.observe(EXPANDED_QUERY).pipe(map(result => result.matches)),
    { initialValue: this.bpObserver.isMatched(EXPANDED_QUERY) },
  );

  /** Compatibility/readability alias for surfaces whose desktop treatment is expanded-only (wide dialogs,
   *  the development playground). New adaptive shell code should prefer `mode`. */
  readonly isDesktop = this.isExpanded;

  readonly mode = computed<LayoutMode>(() =>
    this.isExpanded() ? 'expanded' : this.isAtLeastMedium() ? 'medium' : 'compact',
  );
}
