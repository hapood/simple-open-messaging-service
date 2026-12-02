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
import { CompactOverlayMotion } from './compact-overlay-motion';
import { prefersReducedMotion } from '../../lib/motion-utils';
import { LayoutService, type LayoutMode } from '../../services/layout.service';
import {
  NavStateMachineService,
  type AsidePanel,
} from '../../services/nav-state.service';
import { IconRailComponent } from '../desktop/icon-rail/icon-rail.component';
import { ChatListPaneComponent } from '../desktop/chat-list-pane/chat-list-pane.component';
import { ChatPaneComponent } from '../desktop/chat-pane/chat-pane.component';
import { PeerProfileComponent } from '../peer-profile/peer-profile.component';
import { GroupInfoComponent } from '../group-info/group-info.component';
import { GroupJoinRequestsComponent } from '../group-join-requests/group-join-requests.component';
import { HomeHeaderComponent } from '../home-header/home-header.component';
import { ConversationItem } from '../../services/model';
import { ConversationListService } from '../../services/conversation-list.service';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { PreferenceStore } from '../../services/preference-store.service';
import { CallBannerComponent } from '../call-banner/call-banner.component';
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

/** Two-column layouts treat the active thread row as a toggle. Compact keeps the existing drill-in
 *  behavior so tapping the selected row cannot unexpectedly dismiss the full-screen chat overlay. */
export function shouldCloseChatOnThreadSelect(
  mode: LayoutMode,
  activeThreadId: number | undefined,
  selectedThreadId: number,
): boolean {
  return mode !== 'compact' && activeThreadId === selectedThreadId;
}

/**
 * The single responsive home shell. Hosts the always-mounted chat surface + the aside panel — both driven
 * by {@link NavStateMachineService} signals (NO router-outlets: the router only renders this shell for `/`
 * and `/chat/:threadId`; the state machine owns which thread/panel is shown and mirrors the URL one-way via
 * replaceState). The conversation list is always-mounted chrome (the base view in compact; a column in
 * medium/expanded). The icon rail and resizer exist only in expanded.
 *
 * Layout positioning of the chat/aside slots is CSS-driven and gated by `chat-open` / `aside-open` classes
 * derived from the nav state (e.g. the mobile chat overlay is hidden when no thread is open, so the list
 * shows through).
 */
@Component({
  selector: 'app-home-shell',
  imports: [
    IconRailComponent,
    ChatListPaneComponent,
    ChatPaneComponent,
    PeerProfileComponent,
    GroupInfoComponent,
    GroupJoinRequestsComponent,
    HomeHeaderComponent,
    TranslocoPipe,
    CallBannerComponent,
  ],
  templateUrl: './home-shell.component.html',
  styleUrl: './home-shell.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomeShellComponent {
  private readonly layout = inject(LayoutService);
  private readonly convList = inject(ConversationListService);
  private readonly navState = inject(NavStateMachineService);
  private readonly chatListPane = viewChild(ChatListPaneComponent);
  private readonly preferences = inject(PreferenceStore);
  private readonly toast = inject(ToastService);
  private readonly transloco = inject(TranslocoService);
  private widthWriteRevision = 0;

  readonly mode = this.layout.mode;
  /** Conversation-list width (expanded only), persisted across sessions. */
  readonly listWidth = signal<number>(DEFAULT_LIST);

  /** Chat/aside "open" classes position compact overlays and toggle medium/expanded drawers. */
  readonly chatActive = computed(
    () => this.navState.chatThreadId() !== undefined,
  );
  /** A chat-scoped overlay (peer-profile / group-info) is open. */
  readonly asideActive = computed(() => this.navState.aside().length > 0);
  /** The aside panel kind (template @switch), or undefined when no aside is open. Drawn from the topmost
   *  aside stack entry — drilling into a sub-page keeps the same `panel`, only the entry's `params` change. */
  readonly asideEntry = this.navState.asideTop;
  readonly asideThreadId = computed(
    () => this.asideEntry()?.payload?.threadId ?? this.navState.chatThreadId(),
  );
  readonly asidePanel = computed<AsidePanel | undefined>(
    () => this.navState.asideTop()?.panel,
  );

  private readonly drawerElement =
    viewChild<ElementRef<HTMLElement>>('drawerBody');
  private readonly chatElement = viewChild<ElementRef<HTMLElement>>('chatSlot');
  private readonly asideElement =
    viewChild<ElementRef<HTMLElement>>('asideSlot');
  private readonly zone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);
  private readonly reducedMotion = signal(prefersReducedMotion());
  /** Only the outgoing DOM may lag navigation; active selection and business scopes never do. */
  readonly retainChatPresentation = signal(false);
  private chatMotion?: CompactOverlayMotion;
  private asideMotion?: CompactOverlayMotion;

  /** Previous adaptive mode, used to distinguish compact↔medium (same top-section model) from transitions
   *  involving expanded layout, where the inline Profile/Settings section has no mount point. */
  private previousMode: LayoutMode | undefined;

  constructor() {
    void this.restoreListWidth();
    const preference =
      typeof matchMedia === 'undefined'
        ? undefined
        : matchMedia('(prefers-reduced-motion: reduce)');
    const preferenceChanged = () =>
      this.reducedMotion.set(!!preference?.matches);
    preference?.addEventListener('change', preferenceChanged);
    this.destroyRef.onDestroy(() =>
      preference?.removeEventListener('change', preferenceChanged),
    );
    effect(() => {
      this.drawerElement(); // Apply resting styles when the persistent list first mounts.
      const chat = this.chatElement()?.nativeElement;
      const aside = this.asideElement()?.nativeElement;
      const mode = this.mode();
      const chatOpen = this.chatActive();
      const asideOpen = this.asideActive();
      const reduced = this.reducedMotion();
      if (!chat || !aside) return;
      untracked(() =>
        this.zone.runOutsideAngular(() => {
          this.chatMotion ??= this.createMotion(
            chat,
            (progress, compact) => {
              const list = this.drawerElement()?.nativeElement;
              if (list) {
                list.style.transform = compact
                  ? `translate3d(${-12 * progress}%, 0, 0)`
                  : 'none';
                list.style.opacity = String(compact ? 1 - 0.04 * progress : 1);
              }
            },
            (visible) =>
              this.zone.run(() => this.retainChatPresentation.set(visible)),
          );
          this.asideMotion ??= this.createMotion(aside);
          this.chatMotion.update(mode, chatOpen, reduced);
          this.asideMotion.update(mode, asideOpen, reduced);
        }),
      );
    });
    this.destroyRef.onDestroy(() => {
      this.chatMotion?.destroy();
      this.asideMotion?.destroy();
    });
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
        this.convList.open(tid);
      } else {
        this.convList.close();
      }
    });

    // Responsive overlays, search, and chat-scoped asides survive resize/rotation. Only a transition into
    // or out of expanded layout leaves the compact/medium inline Profile/Settings section, because expanded
    // exposes those destinations through the rail/dialog model instead. Compact↔medium keeps everything.
    effect(() => {
      const mode = this.mode();
      const previous = this.previousMode;
      this.previousMode = mode;
      if (previous !== undefined && crossesExpandedLayout(previous, mode))
        this.navState.resetAdaptiveTopSection();
    });
  }

  private createMotion(
    element: HTMLElement,
    paintExtra: (progress: number, compact: boolean) => void = () => {},
    visible: (visible: boolean) => void = () => {},
  ): CompactOverlayMotion {
    return new CompactOverlayMotion(
      (progress, compact) => {
        element.style.transform = compact
          ? `translate3d(${(1 - progress) * 100}%, 0, 0)`
          : 'none';
        element.style.visibility =
          !compact || progress > 0 ? 'visible' : 'hidden';
        paintExtra(progress, compact);
      },
      visible,
      () => this.layout.freezeReflow(),
      () => this.layout.thawReflow(),
    );
  }

  /** Select a conversation. In a two-column layout the active thread row is a toggle, so selecting it
   *  again closes the chatbox. Otherwise the state machine opens the thread as usual. */
  openChat(item: ConversationItem) {
    if (
      shouldCloseChatOnThreadSelect(
        this.mode(),
        this.navState.chatThreadId(),
        item.threadId,
      )
    ) {
      this.navState.closeChat();
      return;
    }
    this.navState.openChat(item.threadId, { latestSeq: item.messageEndSeq });
  }

  /** Close the aside drawer (desktop drawer-mask click). The state machine clears the aside signal. */
  closeAside() {
    this.navState.closeAside();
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
