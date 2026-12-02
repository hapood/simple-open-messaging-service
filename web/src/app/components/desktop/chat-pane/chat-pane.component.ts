import {
  afterRenderEffect,
  Component,
  computed,
  effect,
  inject,
  input,
  ElementRef,
  isDevMode,
  OnDestroy,
  signal,
  untracked,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { MessageThreadComponent } from '../../message-thread/friend-message.component';
import { ChatEmptyComponent } from '../../chat-empty/chat-empty.component';
import { ConversationListService } from '../../../services/conversation-list.service';
import { NavStateMachineService } from '../../../services/nav-state.service';
import { LayoutService } from '../../../services/layout.service';
import { NativeComposerService } from '../../../services/native-composer.service';
import { prefersReducedMotion } from '../../../lib/motion-utils';
import type { ConversationItem } from '../../../services/model';

/** Only successful group joins animate here; compact open/close motion belongs to the shell. */
const GROUP_JOIN_REVEAL_MS = 300;
/** Easing + start radius for the circular clip-path reveal reserved for a successful group join. */
const EASING = [0.32, 0.72, 0, 1];
const START_RADIUS = 40;
type SlotKey = 'A' | 'B';

/**
 * A/B double-buffered chat pane. Two `MessageThreadComponent` instances stay mounted as stacked absolute
 * layers; one is FOREGROUND (visible) and one is BACKGROUND (rendered but `opacity:0` + `visibility:hidden`,
 * so its kernel keeps measuring layout correctly — `display:none` would zero `offsetHeight`/`scrollHeight`
 * and break the kernel, which measures layout not paint).
 *
 * The host explicitly binds the incoming surface after Angular has applied its inputs.
 * Readiness promotes it, but navigation unbinds outgoing business work immediately.
 * During a compact close only the foreground's inert presentation may survive until
 * the shell reports that its motion has finished. No timer owns binding lifetime.
 * Ordinary pane changes snap; the only pane-owned animation is the group-join reveal.
 * Live metadata cannot bind an unbound surface.
 *
 * The target comes from `ConversationListService.activeThreadId` (driven by NavStateMachineService via the
 * home shell). This component is always-mounted as a direct child of HomeShell (NO router, NO route-reuse
 * strategy) — the kernel never remounts on open/close.
 */
@Component({
  selector: 'app-chat-pane',
  imports: [MessageThreadComponent, ChatEmptyComponent, TranslocoPipe],
  template: `
    <div class="chat-pane" [class.compact]="isCompact()">
      <div
        class="pane-layer"
        [class.pane-fg]="fgSlot() === 'A'"
        [inert]="
          !active() ||
          activeThreadId() !== itemA()?.threadId ||
          fgSlot() !== 'A'
        "
        #layerA
      >
        @if (itemA(); as trd) {
          <app-message-thread
            #threadA
            [threadId]="trd.threadId"
            [userMsgTrd]="trd"
            [nativeComposerActive]="
              activeThreadId() === trd.threadId && fgSlot() === 'A'
            "
            (ready)="onReady('A', $event)"
          />
        }
      </div>
      <div
        class="pane-layer"
        [class.pane-fg]="fgSlot() === 'B'"
        [inert]="
          !active() ||
          activeThreadId() !== itemB()?.threadId ||
          fgSlot() !== 'B'
        "
        #layerB
      >
        @if (itemB(); as trd) {
          <app-message-thread
            #threadB
            [threadId]="trd.threadId"
            [userMsgTrd]="trd"
            [nativeComposerActive]="
              activeThreadId() === trd.threadId && fgSlot() === 'B'
            "
            (ready)="onReady('B', $event)"
          />
        }
      </div>
      @if (!active() && !retainingClose()) {
        <div class="pane-empty"><app-chat-empty /></div>
      } @else if (showLoading()) {
        <div
          class="pane-loading"
          role="status"
          aria-live="polite"
          [attr.aria-label]="'chat.loading' | transloco"
        >
          <svg class="spinner" viewBox="0 0 80 80" aria-hidden="true">
            <circle
              class="spin-track"
              cx="40"
              cy="40"
              r="34"
              pathLength="100"
            />
            <circle class="spin-arc" cx="40" cy="40" r="34" pathLength="100" />
          </svg>
        </div>
      }
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      :host {
        display: block;
        height: 100%;
      }
      .chat-pane {
        position: relative;
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        overflow: hidden;
        /* Solid ground behind both prepared surfaces. */
        background: var(--app-chat-pane-bg);
      }
      /* Two stacked panes, each absolute inset:0 so BOTH keep real layout (offsetHeight) even while the
       background one is hidden. Default = BACKGROUND resting state: invisible + behind (z1). */
      .pane-layer {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        min-height: 0;
        background: var(--app-chat-pane-bg);
        opacity: 0;
        visibility: hidden;
        z-index: 1;
      }
      .pane-layer.pane-fg {
        opacity: 1;
        visibility: visible;
        z-index: 2;
      }
      .pane-layer > app-message-thread {
        display: block;
        flex: 1 1 auto;
        min-height: 0;
      }
      /* Overlays sit at the foreground's z-index (2) but later in DOM order, so they paint above the
       foreground pane — whether that pane is empty (cold start) or still holds stale outgoing content (a
       compact switch in flight, covered until the incoming pane promotes). */
      .pane-empty,
      .pane-loading {
        position: absolute;
        inset: 0;
        z-index: 2;
        display: flex;
        flex-direction: column;
      }
      .pane-empty > app-chat-empty {
        display: block;
        flex: 1 1 auto;
        min-height: 0;
      }
      /* Opaque so the loading surface occludes a stale outgoing pane on compact. The indicator itself waits
       200ms: normal warm opens finish before that threshold and therefore never flash a loading glyph. A
       genuinely cold open gets a small, quiet indicator slightly above optical center instead of dragging
       the old 80px full-page spinner through the route transition. */
      .pane-loading {
        box-sizing: border-box;
        background: var(--app-chat-pane-bg);
        align-items: center;
        justify-content: center;
        padding-bottom: 12vh;
      }
      .spinner {
        width: 28px;
        height: 28px;
        animation:
          chat-pane-spin 0.9s linear infinite,
          chat-pane-spinner-in 100ms ease 200ms both;
      }
      .spin-track {
        fill: none;
        stroke: var(--app-border);
        stroke-width: 6;
        opacity: 0.45;
      }
      .spin-arc {
        fill: none;
        stroke: var(--app-brand);
        stroke-width: 6;
        stroke-linecap: round;
        stroke-dasharray: 60 100;
      }
      @keyframes chat-pane-spin {
        to {
          transform: rotate(360deg);
        }
      }
      @keyframes chat-pane-spinner-in {
        from {
          opacity: 0;
        }
        to {
          opacity: 1;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .spinner {
          animation: chat-pane-spinner-in 0ms linear 200ms both;
        }
      }
    `,
  ],
})
export class ChatPaneComponent implements OnDestroy {
  private readonly convList = inject(ConversationListService);
  private readonly nav = inject(NavStateMachineService);
  private readonly layout = inject(LayoutService);
  private readonly nativeComposer = inject(NativeComposerService);

  /** The thread the shell has marked open (URL-driven; sole writer is the home shell). */
  readonly activeThreadId = this.convList.activeThreadId;
  readonly active = computed(() => this.activeThreadId() !== undefined);
  /** The shell keeps this true until the compact surface is actually offscreen. */
  readonly retainOnClose = input(false);
  readonly retainingClose = signal(false);

  /** Compact layout flag — drives the `.compact` host class and the compact branch of {@link showLoading}.
   *  Template-facing alias of the (private) LayoutService so the template never reaches past the component
   *  boundary — mirrors the `convList`→`activeThreadId` alias pattern below. */
  readonly isCompact = computed(() => this.layout.mode() === 'compact');

  /** Each slot holds the threadId its pane is bound to (undefined → empty, no kernel). The LIVE
   *  ConversationItem is DERIVED from the conv list by that id, so per-user state (mute/pin/block)
   *  updated via applyThreadMeta flows into the bound MessageThreadComponent without a re-switch — the
   *  header's toggle labels + the blocked banner reflect the current state, not a switch-time snapshot. */
  private readonly slotA = signal<number | undefined>(undefined);
  private readonly slotB = signal<number | undefined>(undefined);
  readonly itemA = computed(() => {
    const tid = this.slotA();
    return tid === undefined
      ? undefined
      : this.convList.items().find((t) => t.threadId === tid);
  });
  readonly itemB = computed(() => {
    const tid = this.slotB();
    return tid === undefined
      ? undefined
      : this.convList.items().find((t) => t.threadId === tid);
  });

  /** Which pane is foreground — the SOLE driver of the `.pane-fg` class (and thus visibility). Flipped
   *  synchronously in `promote()`; never lags an animation. */
  readonly fgSlot = signal<SlotKey>('A');
  /** Foreground pane's item — gates the first-load spinner overlay (medium/expanded). */
  readonly fgItem = computed(() =>
    this.fgSlot() === 'A' ? this.itemA() : this.itemB(),
  );

  /** Compact navigation covers the outgoing shell until the incoming pane is ready.
   * Desktop has no slide and keeps a cold-start-only spinner to avoid flashing on switches. */
  readonly showLoading = computed(() => {
    if (!this.active()) return false;
    if (this.isCompact()) {
      const fgId = this.fgSlot() === 'A' ? this.slotA() : this.slotB();
      return fgId !== this.activeThreadId();
    }
    return !this.fgItem();
  });

  // No `{ read: MessageThreadComponent }` — for a component element the default read already yields the
  // component instance (the explicit `read` is redundant), and omitting it lets tests stub `app-message-thread`
  // with a lighter stand-in (the strict `read` would return undefined for a non-matching type).
  private readonly threadA = viewChild<MessageThreadComponent>('threadA');
  private readonly threadB = viewChild<MessageThreadComponent>('threadB');
  private readonly layerA = viewChild('layerA', {
    read: ElementRef<HTMLElement>,
  });
  private readonly layerB = viewChild('layerB', {
    read: ElementRef<HTMLElement>,
  });

  /** The in-flight switch: which background pane is being awaited + the target thread it must report. */
  private pending?: {
    targetId: number;
    bgKey: SlotKey;
    startedAt: number;
    dispatched?: boolean;
    animate: boolean;
  };
  /** The group-join reveal is canceled on navigation and on every layout-mode change. */
  private animA?: Animation;
  private animB?: Animation;
  private readonly reducedMotion = prefersReducedMotion();

  constructor() {
    afterRenderEffect(() => {
      const target = this.activeThreadId();
      const a = this.threadA();
      const b = this.threadB();
      const itemA = this.itemA();
      const itemB = this.itemB();
      untracked(() => {
        if (target === undefined) return;
        const pending = this.pending;
        if (!pending || pending.dispatched || pending.targetId !== target)
          return;
        const pane = pending.bgKey === 'A' ? a : b;
        const item = pending.bgKey === 'A' ? itemA : itemB;
        if (!pane || item?.threadId !== target) return;
        pending.dispatched = true;
        pane.bind();
      });
    });
    // Navigation chooses a slot; afterRenderEffect dispatches its explicit binding command.
    let lastTarget: number | undefined | null = null;
    let waitingForItem = false;
    effect(() => {
      const target = this.activeThreadId();
      const items = this.convList.items();
      untracked(() => {
        if (lastTarget === target && !waitingForItem) return;
        lastTarget = target;
        waitingForItem = false;
        const fgKey = this.fgSlot();
        const fgTid = fgKey === 'A' ? this.slotA() : this.slotB();
        if (target === undefined) {
          this.nativeComposer.hideActive();
          this.clearPending();
          this.cancelSlotAnim('A');
          this.cancelSlotAnim('B');
          const retain =
            this.retainOnClose() && this.isCompact() && !!this.fgItem();
          this.retainingClose.set(retain);
          this.threadA()?.unbind({
            retainPresentation: retain && fgKey === 'A',
          });
          this.threadB()?.unbind({
            retainPresentation: retain && fgKey === 'B',
          });
          if (!retain) this.releasePresentation();
          return;
        }
        this.retainingClose.set(false);
        if (this.pending?.targetId === target) return;
        if (fgTid === target && !this.pending) {
          const fg = fgKey === 'A' ? this.threadA() : this.threadB();
          if (fg?.isWarm()) return;
        }

        this.nativeComposer.hideActive();
        this.clearPending();
        this.cancelSlotAnim('A');
        this.cancelSlotAnim('B');
        // Stop both the outgoing binding and any superseded hidden loader now,
        // never at promotion or after a visual delay.
        this.threadA()?.unbind();
        this.threadB()?.unbind();
        this.releasePresentation();
        if (!items.some((item) => item.threadId === target)) {
          waitingForItem = true;
          return;
        }

        const key: SlotKey =
          fgTid === target ? fgKey : fgKey === 'A' ? 'B' : 'A';
        this.armPending(target, key);
        (key === 'A' ? this.slotA : this.slotB).set(target);
      });
    });
    let previousMode = this.layout.mode();
    effect(() => {
      const mode = this.layout.mode();
      const retain = this.retainOnClose();
      untracked(() => {
        if (mode !== previousMode) {
          previousMode = mode;
          this.cancelSlotAnim('A');
          this.cancelSlotAnim('B');
          // Readiness arriving after a layout snap must not restart an old reveal.
          if (this.pending) this.pending.animate = false;
          this.releasePresentation();
        } else if (!retain) {
          this.releasePresentation();
        }
      });
    });
  }

  /** Shell readiness does not wait for history. Promote only the matching in-flight switch. */
  onReady(key: SlotKey, tid: number): void {
    const p = this.pending;
    if (
      !p ||
      p.bgKey !== key ||
      p.targetId !== tid ||
      this.activeThreadId() !== tid
    )
      return;
    this.perfLog('pane:ready', {
      threadId: tid,
      slot: key,
      elapsedMs: Math.round(performance.now() - p.startedAt),
    });
    this.promote(key);
  }

  ngOnDestroy(): void {
    this.clearPending();
    this.cancelSlotAnim('A');
    this.cancelSlotAnim('B');
  }

  private armPending(targetId: number, bgKey: SlotKey): void {
    this.clearPending();
    this.pending = {
      targetId,
      bgKey,
      startedAt: performance.now(),
      animate: true,
    };
    this.perfLog('pane:init', { threadId: targetId, slot: bgKey });
  }

  private clearPending(): void {
    this.pending = undefined;
  }

  private releasePresentation(): void {
    this.retainingClose.set(false);
    this.threadA()?.releasePresentation();
    this.threadB()?.releasePresentation();
  }

  /** Ordinary switches snap; only an uninterrupted successful group join may reveal. */
  private promote(key: SlotKey): void {
    const pending = this.pending;
    this.clearPending();
    const oldFg = this.fgSlot();
    if (key === oldFg) return;
    this.perfLog('pane:promote', {
      threadId: pending?.targetId,
      fromSlot: oldFg,
      toSlot: key,
      elapsedMs:
        pending === undefined
          ? undefined
          : Math.round(performance.now() - pending.startedAt),
    });
    this.fgSlot.set(key);
    const incoming = (key === 'A' ? this.layerA() : this.layerB())
      ?.nativeElement;
    const transition = pending
      ? this.nav.consumeChatTransition(pending.targetId)
      : 'standard';
    if (
      pending?.animate &&
      this.isCompact() &&
      transition === 'group-joined' &&
      incoming &&
      !this.reducedMotion
    ) {
      // Cancel any in-flight reveal on either layer first (deterministic, tracked — not getAnimations()).
      this.cancelSlotAnim('A');
      this.cancelSlotAnim('B');
      const rect = incoming.getBoundingClientRect();
      const fullR = Math.hypot(rect.width, rect.height) / 2;
      const reveal = incoming.animate(
        [
          { clipPath: `circle(${START_RADIUS}px at 50% 50%)` },
          { clipPath: `circle(${fullR}px at 50% 50%)` },
        ],
        {
          duration: GROUP_JOIN_REVEAL_MS,
          easing: `cubic-bezier(${EASING.join(',')})`,
          fill: 'none',
        },
      );
      if (key === 'A') this.animA = reveal;
      else this.animB = reveal;
    }
  }

  private perfLog(event: string, detail: Record<string, unknown>): void {
    if (isDevMode()) console.log(`[chat-perf] ${event}`, detail);
  }

  private cancelSlotAnim(slot: SlotKey): void {
    const a = slot === 'A' ? this.animA : this.animB;
    if (a) {
      a.cancel();
      if (slot === 'A') this.animA = undefined;
      else this.animB = undefined;
    }
  }
}
