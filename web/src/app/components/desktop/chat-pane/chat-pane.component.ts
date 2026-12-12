import {
  afterRenderEffect,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  ElementRef,
  OnDestroy,
  signal,
  untracked,
  viewChild,
  viewChildren,
  ChangeDetectionStrategy,
} from '@angular/core';
import { ChatboxActivationService } from '../../../services/chatbox-activation.service';
import type { WorkspacePanel } from '../../../services/workspace-pool';
import { WorkspacePanelBinding } from '../../../services/workspace-back';
import { TranslocoPipe } from '@jsverse/transloco';
import { ChatboxComponent } from '../../message-thread/chatbox.component';
import { ChatEmptyComponent } from '../../chat-empty/chat-empty.component';
import { ConversationListService } from '../../../services/conversation-list.service';
import { NavStateMachineService } from '../../../services/nav-state.service';
import { LayoutService } from '../../../services/layout.service';
import { NativeComposerService } from '../../../services/native-composer.service';
import {
  cubeFace,
  cubeOrigin,
  InterruptibleMotion,
  prefersReducedMotion,
} from '../../../lib/motion-utils';
import type { ConversationItem } from '../../../services/model';
import { ComposerDraftService } from '../../../services/composer-draft.service';
import type { AccountComposerDraft } from '../../../../../../shared/account-state';
import {
  composerCubeFaces,
  settleComposerCube,
  stepComposerCube,
  type ComposerCube,
} from './composer-cube';

/** Only successful group joins animate here. Enter and leave slides belong to the wrapper. */
const GROUP_JOIN_REVEAL_MS = 300;
/** Easing + start radius for the circular clip-path reveal reserved for a successful group join. */
const EASING = [0.32, 0.72, 0, 1];
const START_RADIUS = 40;

export interface ChatPaneSlot {
  readonly id: number;
  readonly threadId: number;
  readonly instance: WorkspacePanel;
}

/**
 * Renders the wrapper's pool. The front slot is the actual active instance; other occupied slots stay
 * mounted underneath it. The wrapper raises an existing instance by slot id instead of building a second
 * one. Non-tab exit unbinds the front slot and keeps its inert presentation mounted;
 * finishing the leave animation does not release it. Reopening binds it again.
 */
@Component({
  selector: 'app-chat-pane',
  imports: [ChatboxComponent, ChatEmptyComponent, TranslocoPipe, WorkspacePanelBinding],
  template: `
    <div class="chat-pane" [class.compact]="isCompact()">
      @for (slot of slots(); track slot.id + ':' + slot.threadId) {
        <div
          class="pane-layer"
          [class.pane-fg]="frontSlotId() === slot.id"
          [inert]="!slot.instance.isActive()"
          #layer
          [attr.data-slot]="slot.id"
          [attr.data-thread]="slot.threadId"
        >
          @if (itemFor(slot.threadId); as trd) {
            <app-chatbox
              #thread
              [workspacePanel]="slot.instance" [panelBackHandler]="thread"
              [threadId]="trd.threadId"
              [userMsgTrd]="trd"
              [workspaceActive]="slot.instance.isActive"
              [nativeComposerActive]="slot.instance.isActive()"
              [composerMounted]="composerMounted(trd.threadId)"
              [draftSource]="'host'"
              [seedDraft]="seedFor(trd.threadId)"
              (draftChange)="rememberDraft($event)"
              (ready)="onReady(slot.id, $event)"
            />
          }
        </div>
      }
      <div class="composer-cube" #composerCube></div>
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
      .pane-layer > app-chatbox {
        display: block;
        flex: 1 1 auto;
        min-height: 0;
      }
      /* Overlays sit at the foreground's z-index (2) but later in DOM order, so they paint above the
       foreground pane — whether that pane is empty (cold start) or still holds stale outgoing content (a
       compact switch in flight, covered until the incoming pane promotes). */
      .composer-cube {
        position: absolute;
        z-index: 4;
        inset-inline: 0;
        bottom: 0;
        perspective: 1200px;
        pointer-events: none;
      }
      .composer-face {
        position: absolute;
        inset-inline: 0;
        bottom: 0;
        pointer-events: none;
      }
      .composer-face.current {
        pointer-events: auto;
      }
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
  private readonly composerDrafts = inject(ComposerDraftService);

  /** The thread the shell has marked open (URL-driven; sole writer is the home shell). */
  readonly activeThreadId = inject(ChatboxActivationService).activeThreadId;
  readonly active = computed(() => this.activeThreadId() !== undefined);
  /** The shell keeps this true until the compact surface is actually offscreen. */
  readonly retainOnClose = input(false);
  readonly retainingClose = signal(false);

  /** Compact layout flag — drives the `.compact` host class and the compact branch of {@link showLoading}.
   *  Template-facing alias of the (private) LayoutService so the template never reaches past the component
   *  boundary — mirrors the `convList`→`activeThreadId` alias pattern below. */
  readonly isCompact = computed(() => this.layout.mode() === 'compact');

  /** Occupied pool slots. The wrapper decides which instance is in front. */
  readonly slots = input<readonly ChatPaneSlot[]>([]);
  readonly frontSlotId = input<number | undefined>(undefined);
  /** Leave slide is in progress: stop the front binding and keep its picture. */
  readonly suspended = input(false);
  readonly workspaceTabsVisible = input(false);
  readonly panelReady = output<number>();
  readonly workspaceDraft = output<AccountComposerDraft>();

  readonly itemFor = (threadId: number): ConversationItem | undefined =>
    this.convList.items().find((item) => item.threadId === threadId);

  private readonly cubeState = signal<ComposerCube>({});
  /** Snapshot handed to a face when it is created. Later edits arrive as events and do not rewrite it. */
  private readonly faceSeeds = new Map<number, AccountComposerDraft | null>();
  /** Latest host copy, used as the snapshot for the next face. */
  private readonly remembered = new Map<number, AccountComposerDraft>();

  readonly composerMounted = (threadId: number): boolean =>
    composerCubeFaces(this.cubeState()).some((face) => face.threadId === threadId);

  readonly seedFor = (threadId: number): AccountComposerDraft | null =>
    this.faceSeeds.get(threadId) ?? null;

  rememberDraft(draft: AccountComposerDraft): void {
    this.workspaceDraft.emit(draft);
    if (!draft.plainText.trim()) {
      this.remembered.delete(draft.threadId);
      this.composerDrafts.clear(draft.threadId);
      return;
    }
    this.remembered.set(draft.threadId, draft);
    this.composerDrafts.save(draft);
  }

  private readonly readySlots = signal<ReadonlySet<number>>(new Set());
  readonly showLoading = computed(() => {
    if (!this.active() || this.suspended() || !this.isCompact()) return false;
    const front = this.frontSlotId();
    return front !== undefined && !this.readySlots().has(front);
  });

  // No `{ read: ChatboxComponent }` — for a component element the default read already yields the
  // component instance (the explicit `read` is redundant), and omitting it lets tests stub `app-chatbox`
  // with a lighter stand-in (the strict `read` would return undefined for a non-matching type).
  private readonly threads = viewChildren<ChatboxComponent>('thread');
  private readonly layers = viewChildren('layer', {
    read: ElementRef<HTMLElement>,
  });
  private readonly composerCubeHost =
    viewChild<ElementRef<HTMLElement>>('composerCube');
  private cubeKey = '';
  private readonly cubeFaces = new Map<number, HTMLElement>();
  private readonly outgoingMotion = new InterruptibleMotion();
  private readonly incomingMotion = new InterruptibleMotion();

  private readonly bound = new Set<string>();
  // TODO: Replace thread-keyed/template-created hosts with fixed-content refs
  // managed by workspace navigation. Host active signals own z-index/visibility;
  // this container owns only layout and outer motion. Preserve composer visuals,
  // but trigger rebinding/flip on active host identity, not repeated open intents.
  private readonly mountedThreads = new Map<number, ChatboxComponent>();
  private reveal?: Animation;
  private readonly reducedMotion = prefersReducedMotion();

  constructor() {
    let tabsVisible = false;
    afterRenderEffect(() => {
      const visible = this.workspaceTabsVisible();
      untracked(() => {
        if (visible === tabsVisible) return;
        tabsVisible = visible;
        for (const thread of this.threads()) thread.viewportChanged();
      });
    });
    afterRenderEffect(() => {
      const slots = this.slots();
      const front = this.frontSlotId();
      const host = this.composerCubeHost();
      const layers = this.layers();
      untracked(() => {
        const frontThread = slots.find((slot) => slot.id === front)?.threadId;
        const next = stepComposerCube(
          this.cubeState(),
          frontThread,
          this.reducedMotion,
        );
        if (next !== this.cubeState()) this.cubeState.set(next);
        this.syncFaceSeeds();
        this.parkComposers(host?.nativeElement, layers);
      });
    });
    afterRenderEffect(() => {
      const slots = this.slots();
      const front = this.frontSlotId();
      const suspended = this.suspended();
      const retain = this.retainOnClose() && this.isCompact();
      const threads = this.threads();
      untracked(() => {
        const liveSlots = new Set(slots.map(slot => slot.id));
        this.readySlots.update(ready => new Set([...ready].filter(id => liveSlots.has(id))));
        const live = new Set(slots.map((slot) => slot.threadId));
        const frontThread = slots.find((slot) => slot.id === front)?.threadId;
        for (const [threadId, thread] of this.mountedThreads) {
          if (live.has(threadId)) continue;
          if (!suspended || threadId !== frontThread) thread.unbind();
          this.mountedThreads.delete(threadId);
          this.bound.delete(this.bindingKey(front, threadId));
        }
        for (const thread of threads) {
          const threadId = thread.threadId();
          if (threadId !== undefined) this.mountedThreads.set(threadId, thread);
        }
        if (suspended) {
          this.retainingClose.set(retain && frontThread !== undefined);
          const leaving = threads.find(
            (thread) => thread.threadId() === frontThread,
          );
          const key =
            frontThread === undefined
              ? undefined
              : this.bindingKey(front, frontThread);
          const retiring = slots.find(slot => slot.id === front)?.instance.state === 'preDestroy';
          if (retiring && leaving && key && !this.bound.has(`retain:${key}`)) {
            this.nativeComposer.hideActive();
            leaving.unbind();
            this.readySlots.update(ready => new Set([...ready].filter(id => id !== front)));
            this.bound.delete(key);
            this.bound.add(`retain:${key}`);
          }
          if (retiring && !retain) this.retainingClose.set(false);
          return;
        }
        this.retainingClose.set(false);
        if (frontThread === undefined || front === undefined) return;
        const key = this.bindingKey(front, frontThread);
        if (this.bound.has(key)) return;
        const incoming = threads.find(
          (thread) => thread.threadId() === frontThread,
        );
        if (!incoming) return;
        this.nativeComposer.hideActive();
        this.cancelReveal();
        incoming.bind();
        this.bound.delete(`retain:${key}`);
        this.bound.add(key);
      });
    });
    let previousMode = this.layout.mode();
    effect(() => {
      const mode = this.layout.mode();
      untracked(() => {
        if (mode === previousMode) return;
        previousMode = mode;
        this.cancelReveal();
      });
    });
  }

  /** Readiness of the front instance may reveal a group join. It does not decide which slot is in front. */
  onReady(slotId: number, threadId: number): void {
    this.readySlots.update(slots => new Set([...slots, slotId]));
    this.panelReady.emit(slotId);
    if (this.frontSlotId() !== slotId || this.activeThreadId() !== threadId) {
      return;
    }
    if (
      !this.isCompact() ||
      this.reducedMotion ||
      this.nav.consumeChatTransition(threadId) !== 'group-joined'
    ) {
      return;
    }
    const incoming = this.layers().find(
      (layer) => layer.nativeElement.dataset['slot'] === String(slotId),
    )?.nativeElement;
    if (!incoming) return;
    this.cancelReveal();
    const rect = incoming.getBoundingClientRect();
    const fullR = Math.hypot(rect.width, rect.height) / 2;
    this.reveal = incoming.animate(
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
  }

  ngOnDestroy(): void {
    this.cancelReveal();
    this.outgoingMotion.destroy();
    this.incomingMotion.destroy();
  }

  private syncFaceSeeds(): void {
    const live = new Set(
      composerCubeFaces(this.cubeState()).map((face) => face.threadId),
    );
    for (const threadId of this.faceSeeds.keys()) {
      if (!live.has(threadId)) this.faceSeeds.delete(threadId);
    }
    for (const threadId of live) {
      if (this.faceSeeds.has(threadId)) continue;
      this.faceSeeds.set(
        threadId,
        this.remembered.get(threadId) ??
          this.composerDrafts.get(threadId) ??
          null,
      );
    }
  }

  private parkComposers(
    cube: HTMLElement | undefined,
    layers: readonly ElementRef<HTMLElement>[],
  ): void {
    if (!cube) return;
    const faces = composerCubeFaces(this.cubeState());
    const live = new Set(faces.map((face) => face.threadId));
    for (const layer of layers) {
      const threadId = Number(layer.nativeElement.dataset['thread']);
      const input = layer.nativeElement.querySelector('app-chat-input');
      if (!(input instanceof HTMLElement) || !live.has(threadId)) continue;
      const face = this.faceFor(threadId);
      input.classList.add('composer-cube-face');
      if (input.parentElement !== face) face.appendChild(input);
    }
    for (const [threadId, face] of this.cubeFaces) {
      if (!live.has(threadId)) {
        face.remove();
        this.cubeFaces.delete(threadId);
        continue;
      }
      if (face.parentElement !== cube) cube.appendChild(face);
      face.classList.toggle('current', threadId === this.cubeState().front);
      face.classList.toggle('outgoing', threadId === this.cubeState().outgoing);
    }
    const outgoingId = this.cubeState().outgoing;
    if (
      outgoingId !== undefined &&
      !this.cubeFaces.get(outgoingId)?.querySelector('app-chat-input')
    ) {
      return;
    }
    const key = faces.map((face) => `${face.role}:${face.threadId}`).join('|');
    if (key === this.cubeKey) return;
    this.cubeKey = key;
    this.flipComposers();
  }

  private faceFor(threadId: number): HTMLElement {
    let face = this.cubeFaces.get(threadId);
    if (!face) {
      face = document.createElement('div');
      face.className = 'composer-face';
      this.cubeFaces.set(threadId, face);
    }
    return face;
  }

  private flipComposers(): void {
    const currentId = this.cubeState().front;
    const outgoingId = this.cubeState().outgoing;
    const current =
      currentId !== undefined ? this.cubeFaces.get(currentId) : undefined;
    const outgoing =
      outgoingId !== undefined ? this.cubeFaces.get(outgoingId) : undefined;
    if (!current || !outgoing || current === outgoing) {
      if (current) current.style.transform = 'none';
      return;
    }
    const height = Math.max(current.offsetHeight, outgoing.offsetHeight, 1);
    current.style.transformOrigin = cubeOrigin(90, 'in');
    outgoing.style.transformOrigin = cubeOrigin(90, 'out');
    current.style.transform = cubeFace(90, 'in', height);
    const generation = this.cubeKey;
    this.incomingMotion.retarget(
      current,
      { transform: 'none' },
      { duration: 0.18 },
    );
    this.outgoingMotion.retarget(
      outgoing,
      { transform: cubeFace(90, 'out', height) },
      {
        duration: 0.18,
        onComplete: () => {
          if (this.cubeKey !== generation) return;
          this.cubeState.set(settleComposerCube(this.cubeState()));
          this.cubeKey = '';
        },
      },
    );
  }

  private bindingKey(slotId: number | undefined, threadId: number): string {
    return `${slotId}:${threadId}`;
  }

  private cancelReveal(): void {
    this.reveal?.cancel();
    this.reveal = undefined;
  }
}
