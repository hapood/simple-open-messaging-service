import {
  animate,
  state,
  style,
  transition,
  trigger,
} from '@angular/animations';
import { A11yModule } from '@angular/cdk/a11y';
import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  Injector,
  Signal,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { DlgInfo } from '../../services/dialog-contracts';
import { DialogHostDirective } from '../../services/dialog-host.directive';
import { DialogRegistry } from '../../services/dialog-lifecycle';
import { DialogService } from '../../services/dialog.service';
import { LayoutService } from '../../services/layout.service';
import { GlobalDialogController } from '../../services/dialog-controller';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import { MaterialDialogComponent } from '../material-dialog/material-dialog.component';

// Shared motion policy for routed popups. Medium/expanded always render a centered card; compact page
// surfaces mount immediately, modal cards scale+fade, and immersive viewers fade. This rendering layer
// does not own navigation: :leave merely retains animated nodes while NavStateMachineService remains the
// source of truth for close/back.
const ENTER = '300ms cubic-bezier(0.32, 0.72, 0, 1)';
const LEAVE = '200ms cubic-bezier(0.4, 0, 1, 1)';

const dialogAnim = trigger('dialogAnim', [
  // Rest states. Desktop cards and compact modals are centered via translate(-50%, -50%), so scale must
  // preserve that offset. Page and viewer surfaces fill the compact viewport and rest at the origin.
  state(
    'desktop',
    style({ opacity: 1, transform: 'translate(-50%, -50%) scale(1)' }),
  ),
  state('page', style({ opacity: 1, transform: 'none' })),
  state(
    'modal',
    style({ opacity: 1, transform: 'translate(-50%, -50%) scale(1)' }),
  ),
  state('viewer', style({ opacity: 1, transform: 'none' })),

  transition('void => desktop', [
    style({ opacity: 0, transform: 'translate(-50%, -50%) scale(0.96)' }),
    animate(ENTER),
  ]),
  transition('void => modal', [
    style({ opacity: 0, transform: 'translate(-50%, -50%) scale(0.96)' }),
    animate(ENTER),
  ]),
  transition('desktop => void', [
    animate(
      LEAVE,
      style({ opacity: 0, transform: 'translate(-50%, -50%) scale(0.98)' }),
    ),
  ]),
  transition('modal => void', [
    animate(
      LEAVE,
      style({ opacity: 0, transform: 'translate(-50%, -50%) scale(0.98)' }),
    ),
  ]),
]);

@Component({
  selector: 'app-root-popup',
  imports: [
    DialogHostDirective,
    A11yModule,
    MaterialDialogComponent,
    NgComponentOutlet,
    TranslocoPipe,
  ],
  animations: [dialogAnim],
  templateUrl: './root-popup.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './root-popup.component.scss',
})
export class RootPopupComponent {
  protected readonly lifecycle = inject(DialogRegistry);
  private readonly parentInjector = inject(Injector);
  protected ref(id: number) {
    return this.controller.ref(id);
  }
  protected dialogInjector(id: number) {
    return this.lifecycle.injector(this.ref(id), this.parentInjector);
  }

  dlgList: Signal<DlgInfo[]>;
  protected readonly rootDialogs = computed(() => this.dlgList());
  /** Retains the closing dialog's mode after dlgList becomes empty, so MaterialDialog can choose the
   * correct backdrop exit behavior during that same render pass. */
  protected readonly instantBackdropHide = signal(false);
  // Medium/expanded render popups as centered cards; compact uses a full-screen overlay.
  protected readonly isCard = inject(LayoutService).isAtLeastMedium;
  private readonly controller = inject(GlobalDialogController);
  private readonly appBack = inject(AppBackDispatcherService);

  constructor(private routeService: DialogService) {
    this.dlgList = this.routeService.dlgList;
    effect(() => {
      const top = this.rootDialogs().at(-1);
      if (top)
        this.instantBackdropHide.set(
          !this.isCard() && top.presentation === 'page',
        );
    });
    // A browser text selection belongs to the document rather than to a dialog. Without explicitly
    // releasing it, opening/closing a stacked dialog can leave highlighted text visible on the newly
    // exposed surface. Track the top entry (not merely the stack length) so sibling replacements clear it
    // too; the initial empty state is intentionally a no-op.
    let previousTopId: number | undefined;
    effect(() => {
      const topId = this.rootDialogs().at(-1)?.id;
      if (previousTopId !== undefined && topId !== previousTopId) {
        document.getSelection()?.removeAllRanges();
      }
      previousTopId = topId;
    });
  }

  protected dialogState(
    info: DlgInfo,
  ): 'desktop' | 'page' | 'modal' | 'viewer' {
    if (info.presentation === 'chatbox' || info.presentation === 'right')
      return 'modal';
    return this.isCard() ? 'desktop' : info.presentation;
  }

  onBackdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('material-modal')) {
      const top = this.rootDialogs().at(-1);
      if (top) this.lifecycle.requestBack(top.id);
    }
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscape(event: Event): void {
    if (!this.appBack.handleBack()) return;
    event.preventDefault();
    event.stopPropagation();
  }
}
