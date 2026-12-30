import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, ViewChild,
  ViewContainerRef, effect, inject, signal, untracked,
} from '@angular/core';
import { prefersReducedMotion } from '../../lib/motion-utils';
import {
  OVERLAY_CLOSE_DURATION_MS,
  OVERLAY_OPEN_DURATION_MS,
  OverlayMotion,
  UnderlayMotion,
} from '../../lib/overlay-motion';
import type { DialogController, DialogLayer, DialogWindow } from '../../services/dialog-controller';
import { DialogHostDirective } from '../../services/dialog-host.directive';
import { presentationOf, resolvePresentation, type DialogPresentation } from '../../services/dialog-presentation';
import { LayoutService, type LayoutMode } from '../../services/layout.service';

/** The host is the stationary input shield. Only the inner panel moves. */
@Component({
  selector: 'app-dialog-shell',
  imports: [NgComponentOutlet, DialogHostDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(click)': 'backdrop($event)' },
  template: `
    <div #underlay class="dialog-underlay">
      <div #panel class="dialog-panel">
        @let dialog = content();
        <ng-container [ngComponentOutlet]="dialog.component"
          [ngComponentOutletInputs]="dialog.inputs"
          [ngComponentOutletInjector]="dialog.ref.injector(parent)"
          [dialogRef]="dialog.ref" />
      </div>
    </div>
  `,
  styleUrl: './dialog-shell.component.scss',
})
export class DialogShellComponent implements DialogLayer {
  @ViewChild('underlay', { static: true }) private underlay!: ElementRef<HTMLElement>;
  @ViewChild('panel', { static: true }) private panel!: ElementRef<HTMLElement>;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly layout = inject(LayoutService);
  protected readonly parent = inject(Injector);
  protected readonly content = signal<DialogWindow>(undefined!);
  get current(): DialogWindow { return untracked(this.content); }
  private owner?: DialogController;
  private policy!: DialogPresentation;
  private mode?: LayoutMode;
  private unregister?: () => void;
  private dispose!: () => void;
  occludesUnderlay = false;
  private readonly motion = new OverlayMotion({
    element: () => this.panel?.nativeElement,
    applyState: (state) => {
      this.panel?.nativeElement.classList.toggle('moving', state === 'moving');
    },
  });
  private readonly underlayMotion = new UnderlayMotion({
    element: () => this.underlay?.nativeElement,
    applyState: (state) => {
      this.underlay?.nativeElement.classList.toggle('underlay-moving', state === 'moving');
    },
  });

  constructor() {
    effect(() => {
      const mode = this.layout.mode();
      if (mode !== this.mode) untracked(() => this.present(false));
    });
    inject(DestroyRef).onDestroy(() => {
      this.motion.destroy();
      this.underlayMotion.destroy();
      this.unregister?.();
      this.current?.ref.release('owner-destroyed');
    });
  }

  mount(owner: DialogController, entry: DialogWindow, dispose: () => void): void {
    this.owner = owner;
    this.dispose = dispose;
    this.policy = presentationOf(entry.component);
    this.content.set(entry);
    this.unregister = owner.register(this);
    this.present(true);
  }

  stack(index: number, top: boolean): void {
    this.host.style.zIndex = String(index);
    this.host.inert = !top;
  }

  setCovered(covered: boolean, animated: boolean, durationMs?: number): void {
    const canParallax = this.mode === 'compact' && this.host.dataset['surface'] === 'fullscreen';
    this.underlayMotion.update(
      canParallax && covered,
      canParallax && animated && !prefersReducedMotion(),
      durationMs,
    );
  }

  holdUnderlay(): void {
    this.underlayMotion.interrupt();
  }

  reopen(entry: DialogWindow): void {
    // Replacing the injector gives the new request a fresh business instance.
    this.content.set(entry);
    this.present(true);
  }

  hide(): void { this.present(true); }

  private present(transition: boolean): void {
    const mode = untracked(this.layout.mode);
    const { surface: kind, motion } = resolvePresentation(this.policy, mode);
    const slide = motion === 'slide';
    const animate = transition && (!this.mode || this.mode === mode) && slide && !prefersReducedMotion();
    this.mode = mode;
    const panel = this.panel.nativeElement;
    this.host.dataset['surface'] = kind;
    this.host.style.setProperty('--dialog-width', `${this.policy.width ?? 480}px`);
    this.host.style.setProperty('--dialog-height', this.policy.height ? `${this.policy.height}px` : 'auto');
    const open = !this.current.ref.closed;
    panel.inert = !open;
    this.occludesUnderlay = mode === 'compact' && kind === 'fullscreen' && slide;
    if (!this.occludesUnderlay) {
      this.underlayMotion.update(false, false);
    }
    const fromProgress = this.motion.currentProgress();
    const targetProgress = open ? 1 : 0;
    const durationMs = animate
      ? (open ? OVERLAY_OPEN_DURATION_MS : OVERLAY_CLOSE_DURATION_MS) *
        Math.abs(targetProgress - fromProgress)
      : undefined;
    this.motion.update(open, animate, open ? undefined : () => this.destroy());
    this.owner?.notifyPlaneMotion(animate && this.occludesUnderlay, durationMs);
  }

  protected backdrop(event: MouseEvent): void {
    if (event.target !== this.host && event.target !== this.underlay.nativeElement) return;
    if (this.host.inert || this.policy.backdropDismiss === false) return;
    const kind = this.host.dataset['surface'];
    if (kind === 'modal' || kind === 'drawer') this.current.ref.requestBack();
  }

  destroy(): void {
    this.unregister?.();
    this.unregister = undefined;
    this.dispose();
  }
}

/** Attach a dynamic outlet without moving content outside its owning injector. */
export function attachDialogHost(owner: DialogController, outlet: ViewContainerRef): void {
  const detach = owner.attach(entry => {
    const shell = outlet.createComponent(DialogShellComponent);
    shell.instance.mount(owner, entry, () => {
      if (!shell.hostView.destroyed) shell.destroy();
    });
  });
  outlet.injector.get(DestroyRef).onDestroy(detach);
}
