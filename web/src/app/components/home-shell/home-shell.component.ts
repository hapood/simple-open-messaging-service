import {
  Component,
  computed,
  effect,
  inject,
  signal,
  viewChild,
  ChangeDetectionStrategy,
  DestroyRef,
  ElementRef,
  NgZone,
  untracked,
} from '@angular/core';
import { LayoutService, type LayoutMode } from '../../services/layout.service';
import {
  NavStateMachineService,
} from '../../services/nav-state.service';
import { IconRailComponent } from '../desktop/icon-rail/icon-rail.component';
import { ChatListPaneComponent } from '../desktop/chat-list-pane/chat-list-pane.component';
import { WorkspaceComponent } from '../workspace/workspace.component';
import { HomeHeaderComponent } from '../home-header/home-header.component';
import { ConversationItem } from '../../services/model';
import { ConversationService } from '../../services/conversation.service';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { PreferenceStore } from '../../services/preference-store.service';

import { prefersReducedMotion } from '../../lib/motion-utils';
import { UnderlayMotion } from '../../lib/overlay-motion';
import { GlobalDialogController } from '../../services/dialog-controller';
import { ToastService } from '../../services/toast.service';

const LIST_WIDTH_KEY = 'soms.client.listWidth';
const MIN_LIST = 280,
  MAX_LIST = 480,
  DEFAULT_LIST = 360;
const LIST_KEY_STEP = 16;

/** Pure keyboard-width reducer kept outside the component so the resizer contract is regression-testable
 *  without mounting the full authenticated shell. Returns undefined for keys the separator does not own. */
export function nextConversationListWidth(
  current: number,
  key: string,
): number | undefined {
  let candidate: number;
  if (key === 'ArrowLeft') candidate = current - LIST_KEY_STEP;
  else if (key === 'ArrowRight') candidate = current + LIST_KEY_STEP;
  else if (key === 'Home') candidate = MIN_LIST;
  else if (key === 'End') candidate = MAX_LIST;
  else return undefined;
  return Math.min(MAX_LIST, Math.max(MIN_LIST, candidate));
}

/** Only expanded has a different top-level destination model (rail + dialogs instead of inline sections). */
export function crossesExpandedLayout(
  previous: LayoutMode,
  next: LayoutMode,
): boolean {
  return previous !== next && (previous === 'expanded' || next === 'expanded');
}

/**
 * The single responsive home shell. Hosts the always-mounted chat surface — both driven
 * by {@link NavStateMachineService} signals (NO router-outlets: the router only renders this shell for `/`
 * and `/chat/:threadId`; the state machine owns which thread/panel is shown and mirrors the URL one-way via
 * replaceState). The conversation list is always-mounted chrome (the base view in compact; a column in
 * medium/expanded). The icon rail and resizer exist only in expanded.
 *
 * The chat slot is only a placeholder. Compact enter, leave, and click-shielding belong to
 * {@link WorkspaceComponent}.
 */
@Component({
  selector: 'app-home-shell',
  imports: [
    IconRailComponent,
    ChatListPaneComponent,
    WorkspaceComponent,
    HomeHeaderComponent,
    TranslocoPipe,
  ],
  templateUrl: './home-shell.component.html',
  styleUrl: './home-shell.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomeShellComponent {
  private readonly layout = inject(LayoutService);
  private readonly globalDialogs = inject(GlobalDialogController, { optional: true });
  private readonly convList = inject(ConversationService);
  private readonly navState = inject(NavStateMachineService);
  private readonly drawerBody = viewChild<ElementRef<HTMLElement>>('drawerBody');
  private readonly chatListPane = viewChild(ChatListPaneComponent);
  readonly listMotionSuppressed = signal(false);
  private readonly drawerUnderlayMotion = new UnderlayMotion({
    element: () => this.drawerBody()?.nativeElement,
    applyState: (state) => {
      const moving = state === 'moving';
      this.drawerBody()?.nativeElement.classList.toggle('underlay-moving', moving);
      this.listMotionSuppressed.set(moving);
    },
  });
  private readonly preferences = inject(PreferenceStore);
  private readonly toast = inject(ToastService);
  private readonly transloco = inject(TranslocoService);
  private widthWriteRevision = 0;

  readonly mode = this.layout.mode;
  /** Conversation-list width (expanded only), persisted across sessions. */
  readonly listWidth = signal<number>(DEFAULT_LIST);

  /** Chat "open" classes position compact overlays and toggle medium/expanded drawers. */
  readonly chatActive = computed(
    () => this.navState.workspacePage() !== undefined,
  );
  /** Previous adaptive mode, used to distinguish compact↔medium (same top-section model) from transitions
   *  involving expanded layout, where the inline Profile/Settings section has no mount point. */
  private previousMode: LayoutMode | undefined;

  constructor() {
    const destroyRef = inject(DestroyRef);
    if (this.globalDialogs) {
      destroyRef.onDestroy(
        this.globalDialogs.registerBasePlane({
          rank: 0,
          active: true,
          occludesUnderlay: false,
          setCovered: (covered, animated, durationMs) => {
            const compact = this.mode() === 'compact';
            this.drawerUnderlayMotion.update(
              compact && covered,
              compact && animated && !prefersReducedMotion(),
              durationMs,
            );
          },
          holdUnderlay: () => this.drawerUnderlayMotion.interrupt(),
        }),
      );
    }
    destroyRef.onDestroy(() => this.drawerUnderlayMotion.destroy());
    void this.restoreListWidth();
    // Navigation owns both selection edges immediately; motion retains only inert presentation.
    effect(() => {
      const tid = this.navState.chatThreadId();
      if (tid !== undefined) {
        if (
          this.convList.navigationReady() &&
          !this.convList.items().some((item) => item.threadId === tid)
        ) {
          this.toast.warn(
            this.transloco.translate('errors.biz.threadNotFound'),
          );
          this.navState.closeChat();
          return;
        }
      }
    });

    // Responsive overlays and search survive resize/rotation. Only a transition into
    // or out of expanded layout leaves the compact/medium inline Profile/Settings section, because expanded
    // exposes those destinations through the rail/dialog model instead. Compact↔medium keeps everything.
    effect(() => {
      const mode = this.mode();
      const previous = this.previousMode;
      this.previousMode = mode;
      if (mode !== 'compact') {
        this.drawerUnderlayMotion.update(false, false);
      }
      if (previous !== undefined && crossesExpandedLayout(previous, mode))
        this.navState.resetAdaptiveTopSection();
    });
  }

  /** Selecting a conversation opens or activates it; only Back dismisses the chat. */
  openChat(item: ConversationItem) {
    const intent = this.navState.workspaceTabMode() ? 'tab' : this.navState.pendingListIntent();
    this.navState.pendingListIntent.set('replace');
    this.navState.openChat(item.threadId, {
      latestSeq: item.messageEndSeq,
      intent,
    });
  }

  /** After a group is created, refresh the shared thread list (forwarded to icon-rail / nav-drawer). */
  refresh = () => this.chatListPane()?.refresh();

  // --- resizable conversation-list pane (expanded only) ---
  startResize(event: MouseEvent) {
    event.preventDefault();
    const startX = event.clientX;
    const startW = this.listWidth();
    const onMove = (ev: MouseEvent) => {
      this.listWidth.set(this.clampListWidth(startW + (ev.clientX - startX)));
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      this.saveListWidth(this.listWidth());
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }
  resetWidth() {
    this.listWidth.set(DEFAULT_LIST);
    this.saveListWidth(DEFAULT_LIST);
  }
  /** Keyboard equivalent of the pointer resizer. Arrow keys adjust by one spacing step; Home/End jump to
   *  bounds. Persist immediately because a keyboard interaction has no pointer-up commit edge. */
  onResizerKeydown(event: KeyboardEvent) {
    const next = nextConversationListWidth(this.listWidth(), event.key);
    if (next === undefined) return;
    event.preventDefault();
    this.listWidth.set(next);
    this.saveListWidth(next);
  }
  private async restoreListWidth(): Promise<void> {
    const revision = this.widthWriteRevision;
    const value = await this.preferences.get<number>(LIST_WIDTH_KEY);
    if (revision !== this.widthWriteRevision) return;
    if (typeof value === 'number' && Number.isFinite(value)) {
      this.listWidth.set(this.clampListWidth(value));
    }
  }
  private clampListWidth(w: number) {
    return Math.min(MAX_LIST, Math.max(MIN_LIST, w));
  }
  private saveListWidth(w: number) {
    this.widthWriteRevision++;
    void this.preferences.set(LIST_WIDTH_KEY, w).catch(() => {});
  }
}
