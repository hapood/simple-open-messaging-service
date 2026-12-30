import {
  ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef,
  inject, InjectionToken, signal, untracked, viewChild, ViewContainerRef,
} from '@angular/core';
import { WorkspacePaneComponent } from './workspace-pane.component';
import { arrangePanes, columnEdges, MIN_PANE_WIDTH } from './workspace-layout';
import { injectPlatform } from '../../services/platform-bridge';
import { ConversationService } from '../../services/conversation.service';
import { ChatboxComponent } from '../message-thread/chatbox.component';

import type { ConversationBindingInput } from '../message-thread/chat-surface-lifecycle';

import { ForwardDetailComponent } from '../forward-detail/forward-detail.component';
import type { ForwardWorkspacePage } from '../../services/workspace-page';
import { QuoteChainChatboxComponent } from '../quote-chain/quote-chain-chatbox.component';
import type { QuoteChainTabContent } from '../../services/workspace-tab';
import { uuid } from '../../lib/uuid';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import {
  OVERLAY_CLOSE_DURATION_MS,
  OVERLAY_OPEN_DURATION_MS,
  OverlayMotion,
  UnderlayMotion,
} from '../../lib/overlay-motion';
import {
  GlobalDialogController,
  type DialogBasePlane,
} from '../../services/dialog-controller';
import { LayoutService } from '../../services/layout.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import type { ChatboxHostRef } from '../message-thread/chatbox-host.contract';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { prefersReducedMotion } from '../../lib/motion-utils';
import { WorkspacePool } from '../../services/workspace-pool';
import type { TabId, WorkspaceTab } from '../../services/workspace-tab';

type MountedContent = ConversationBindingInput | QuoteChainTabContent | ForwardWorkspacePage;

export const WORKSPACE_CAPACITY = new InjectionToken<number>('Workspace capacity', { factory: () => 5 });

/** Owns navigation, pane placement and the interruptible workspace slide. */
@Component({
  selector: 'app-workspace',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="shield" [class.blocking]="target() === 'shown' || animating()"></div>
    <div class="underlay" #underlay>
      <div class="panel" #panel>
        <header class="workspace-controls">
          <button type="button" (click)="handleBack()">Back</button>
          <button type="button" [attr.aria-pressed]="tabMode()" (click)="setTabMode(!tabMode())">Tabs</button>
        </header>
        @if (tabMode()) {
          <div class="tabs" role="tablist">
            @for (tab of tabs(); track tab.tabId) {
              <div class="tab">
                <button type="button" role="tab" [attr.aria-selected]="tab.tabId === selectedTabId()" (click)="activateTab(tab.tabId)">{{ tabLabel(tab) }}</button>
                <button type="button" aria-label="Close tab" (click)="closeTab(tab.tabId)">×</button>
              </div>
            }
            @if (columnLimit() > 1) {
              <div class="columns">
                <button type="button" aria-label="Configure columns" [attr.aria-expanded]="settingsOpen()" (click)="settingsOpen.set(!settingsOpen())">⚙</button>
                @if (settingsOpen()) {
                  <select aria-label="Visible columns" (change)="setColumns(+$any($event.target).value)">
                    @for (n of columnOptions; track n) {
                      <option [value]="n" [selected]="n === columns()" [disabled]="n > columnLimit()">{{n}}</option>
                    }
                  </select>
                }
              </div>
            }
          </div>
        }
        <div class="workspace-body" #body (touchstart)="beginSwipe($event)" (touchend)="endSwipe($event)" (touchcancel)="swipe = undefined">
          <ng-container #hosts />
          @for (edge of dividers(); track $index) {
            <div class="divider" role="separator" tabindex="0" aria-orientation="vertical"
              [attr.aria-label]="'Resize columns ' + ($index + 1) + ' and ' + ($index + 2)"
              [attr.aria-valuenow]="edge" [style.left.%]="edge"
              (pointerdown)="startDrag($event, $index + 1)" (pointermove)="moveDrag($event)"
              (pointerup)="endDrag($event)" (pointercancel)="endDrag($event)"
              (lostpointercapture)="endDrag($event)" (keydown)="resizeKey($event, $index + 1)"
              (dblclick)="resetWidths()"></div>
          }
        </div>
      </div>
    </div>
  `,
  styles: [`
    :host { display:flex; flex:1 1 auto; min-width:0; min-height:0; position:relative; pointer-events:none; }
    .underlay,.panel,.shield { position:absolute; inset:0; min-height:0; min-width:0; }
    .underlay.underlay-moving { will-change:transform; }
    .shield.blocking { pointer-events:auto; }
    .panel { display:flex; flex-direction:column; visibility:hidden; opacity:0; background:var(--app-chat-pane-bg); contain:layout paint style; }
    .panel.moving { will-change:transform; box-shadow:-8px 0 24px rgb(0 0 0 / 14%); }
    .workspace-controls { display:flex; height:40px; flex:0 0 40px; }
    button { height:40px; padding:0 12px; line-height:24px; border:0; background:transparent; color:inherit; }
    .tabs { display:flex; height:40px; flex:0 0 40px; overflow-x:auto; }
    .tab { display:flex; flex:none; height:40px; }
    [aria-selected=true] { box-shadow:inset 0 -2px var(--app-brand); }
    .columns { display:flex; flex:none; align-items:center; margin-left:auto; position:sticky; right:0; background:var(--app-chat-pane-bg); }
    .columns select { color:inherit; background:inherit; height:32px; }
    .tab { max-width:240px; }
    [role=tab] { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .divider { position:absolute; inset-block:0; width:12px; margin-left:-6px; z-index:2; cursor:col-resize; touch-action:none; user-select:none; }
    .divider::after { content:''; position:absolute; inset-block:0; left:5px; width:1px; background:#8885; }
    .divider:is(:hover,:focus-visible,:active)::after { width:3px; background:var(--app-brand); }
    .workspace-body { position:relative; flex:1 1 auto; min-height:0; --soms-safe-top:0px; }
  `],
})
export class WorkspaceComponent {
  private readonly nav = inject(NavStateMachineService);
  private readonly layout = inject(LayoutService);
  private readonly globalDialogs = inject(GlobalDialogController, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly underlay = viewChild<ElementRef<HTMLElement>>('underlay');
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  private readonly body = viewChild<ElementRef<HTMLElement>>('body');
  private readonly panes = new Map<ChatboxHostRef, WorkspacePaneComponent>();
  private readonly singleNativeSurface = injectPlatform().kind === 'android';
  readonly pool = new WorkspacePool(inject(WORKSPACE_CAPACITY));
  readonly columnOptions = Array.from({ length: this.pool.capacity }, (_, i) => i + 1);
  readonly columnLimit = signal(1);
  readonly requestedColumns = signal(1);
  readonly settingsOpen = signal(false);
  readonly columns = computed(() => this.tabMode() ? Math.min(this.requestedColumns(), this.columnLimit()) : 1);
  private visible: TabId[] = [];
  private settled = false;
  private readonly tabRecords = signal<readonly WorkspaceTab[]>([]);
  readonly tabs = this.tabRecords.asReadonly();
  private readonly tabHosts = new Map<TabId, ChatboxHostRef>();
  private readonly hosts = viewChild('hosts', { read: ViewContainerRef });

  private readonly conversations = inject(ConversationService);

  private pending?: { host: ChatboxHostRef; controller: AbortController };
  private readonly preparing = signal(false);
  private releaseAvoidance?: () => void;

  private cancelPending(): void {
    const pending = this.pending;
    this.pending = undefined;
    pending?.controller.abort();
    pending?.host.destroy();
    this.preparing.set(false);
    this.releaseAvoidance?.();
    this.releaseAvoidance = undefined;
  }

  private candidate(): ChatboxHostRef | undefined {
    if (!this.pool.full) return undefined;
    return this.tabs().map(tab => this.tabHosts.get(tab.tabId)).find(host => host && !host.show());
  }

  private mount(page: MountedContent, candidate?: ChatboxHostRef): ChatboxHostRef {
    const container = this.hosts();
    if (!container) throw new Error('Workspace is not mounted');
    if (candidate instanceof ChatboxComponent && page.kind === 'chat') {
      this.forgetHost(candidate);
      try {
        candidate.bind(page);
        return candidate;
      } catch (error) {
        candidate.destroy();
        throw error;
      }
    }
    const paneRef = container.createComponent(WorkspacePaneComponent);
    try {
      paneRef.changeDetectorRef.detectChanges();
      const pane = paneRef.instance;
      pane.place(-1, this.edgesFor(Math.min(this.columns(), this.tabs().length + 1)));
      const content = pane.content();
      const ref = page.kind === 'chat' ? content.createComponent(ChatboxComponent)
        : page.kind === 'forward' ? content.createComponent(ForwardDetailComponent)
        : content.createComponent(QuoteChainChatboxComponent);
      const host = ref.instance;
      const focus = () => {
        if (!host.show() || host.idle() || host.active() || this.target() !== 'shown') return;
        const tab = this.tabs().find(t => this.tabHosts.get(t.tabId) === host);
        if (tab) this.activateTab(tab.tabId);
      };
      pane.element.addEventListener('pointerdown', focus, { capture: true, signal: host.lifetime });
      pane.element.addEventListener('focusin', focus, { capture: true, signal: host.lifetime });
      if (host instanceof ChatboxComponent && page.kind === 'chat') {
        ref.changeDetectorRef.detectChanges();
        host.bind(page);
      } else if (host instanceof QuoteChainChatboxComponent && page.kind === 'quote-chain') {
        host.bind(page);
      } else if (host instanceof ForwardDetailComponent && page.kind === 'forward') {
        ref.setInput('page', page);
      } else throw new Error('Workspace content and host disagree');
      ref.changeDetectorRef.detectChanges();
      this.panes.set(host, pane);
      host.lifetime.addEventListener('abort', () => {
        this.forgetHost(host);
        this.panes.delete(host);
        if (!paneRef.hostView.destroyed) paneRef.destroy();
      }, { once: true });
      return host;
    } catch (error) {
      paneRef.destroy();
      throw error;
    }
  }

  private forgetHost(host: ChatboxHostRef): void {
    for (const [id, assigned] of this.tabHosts) {
      if (assigned !== host) continue;
      this.tabHosts.delete(id);
      this.tabRecords.update(tabs => tabs.filter(tab => tab.tabId !== id));
    }
  }

  private beginPreparation(): void {
    this.show();
    this.motion.interrupt();
    this.globalDialogs?.holdPlaneUnderlays(this.basePlane);
    this.preparing.set(true);
    if (!this.releaseAvoidance) {
      const outgoing = this.visible.length >= this.columns() ? this.visible.at(-1) : undefined;
      const host = outgoing && this.tabHosts.get(outgoing);
      if (host) this.releaseAvoidance = this.panes.get(host)?.composer.acquireAvoidance();
    }
    this.pool.find(host => host.active())?.deactivate();
    if (this.tabs().length) this.resumePresentation();
  }

  private open(page: MountedContent): void {
    const existing = this.tabs().find(({ content }) => page.kind === 'chat'
      ? content.kind === 'chat' && content.threadId === page.threadId
      : page.kind === 'forward'
        ? content.kind === 'forward' && content.rootBundleId === page.rootBundleId && content.bundleId === page.bundleId
        : content.kind === 'quote-chain' && content.threadId === page.threadId && content.seq === page.seq);
    if (existing) {
      const host = this.tabHosts.get(existing.tabId);
      const reopen = page.kind === 'chat' && this.nav.chatOpenIntent() !== 'switch';
      if (reopen) this.tabRecords.update(tabs => tabs.map(tab => tab === existing ? { ...tab, content: page } : tab));
      this.select(existing.tabId, this.nav.chatOpenIntent() === 'switch');
      if (reopen && host instanceof ChatboxComponent) host.reopen(page.readSeq);
      return;
    }
    this.beginPreparation();
    const previous = this.pending;
    this.pending = undefined;
    previous?.controller.abort();
    let reuse: ChatboxHostRef | undefined;
    if (previous?.host instanceof ChatboxComponent && page.kind === 'chat') {
      reuse = previous.host;
    } else {
      previous?.host.destroy();
      const candidate = this.candidate();
      if (candidate instanceof ChatboxComponent && page.kind === 'chat') {
        this.pool.take(candidate);
        reuse = candidate;
      }
    }
    try {
      const host = this.mount(page, reuse);
      const controller = new AbortController();
      const request = { host, controller };
      this.pending = request;
      const destination = this.nav.workspacePage();
      host.prepareFrame(controller.signal, () => {
        if (this.pending !== request || this.nav.workspacePage() !== destination || this.target() !== 'shown') return;
        this.pending = undefined;
        if (this.pool.full) {
          const victim = this.candidate() ?? this.tabHosts.get(this.visible[this.visible.length - 1]);
          if (victim) {
            victim.setPresentation(false, true);
            this.pool.destroy(victim);
          }
        }
        const tabId = uuid() as TabId;
        this.pool.add(host);
        this.tabHosts.set(tabId, host);
        const content = page.kind === 'forward' ? {
          kind: page.kind, rootBundleId: page.rootBundleId, bundleId: page.bundleId, accessContext: page.accessContext,
        } : page;
        this.tabRecords.update(tabs => [...tabs, { tabId, content }]);
        this.select(tabId);
      });
    } catch (error) {
      this.cancelPending();
      const previousId = this.selectedTabId();
      if (previousId && this.tabHosts.has(previousId)) this.activateTab(previousId);
      else this.hide();
      throw error;
    }
  }
  private readonly tabsEnabled = signal(false);
  readonly tabMode = this.tabsEnabled.asReadonly();
  private readonly selectedTab = signal<TabId | null>(null);
  readonly selectedTabId = this.selectedTab.asReadonly();
  private compact = false;
  private readonly underlayMotion = new UnderlayMotion({
    element: () => this.underlay()?.nativeElement,
    applyState: (state) => {
      this.underlay()?.nativeElement.classList.toggle('underlay-moving', state === 'moving');
    },
  });
  private readonly basePlane: DialogBasePlane = (() => {
    const owner = this;
    return {
      rank: 1,
      get active() {
        return owner.compact && (owner.target() === 'shown' || owner.animating());
      },
      get occludesUnderlay() {
        return owner.compact && owner.target() === 'shown' && !owner.preparing();
      },
      setCovered: (covered, animated, durationMs) => {
        const canParallax = owner.compact && (owner.target() === 'shown' || owner.animating());
        owner.underlayMotion.update(
          canParallax && covered,
          canParallax && animated && !prefersReducedMotion(),
          durationMs,
        );
      },
      holdUnderlay: () => owner.underlayMotion.interrupt(),
    };
  })();
  private readonly motion = new OverlayMotion(
    {
      element: () => this.panel()?.nativeElement,
      applyState: (state) => {
        const element = this.panel()?.nativeElement;
        if (!element) return;
        const moving = state === 'moving';
        const visible = moving || state === 1;
        element.classList.toggle('moving', moving);
        if (!this.compact && !moving) element.style.transform = 'none';
        element.style.visibility = visible ? 'visible' : 'hidden';
        element.style.opacity = visible ? '1' : '0';
        element.inert = !visible;
        element.style.pointerEvents = visible ? 'auto' : 'none';
      },
    },
  );
  /** Presentation destination is independent of navigation and tab activation. */
  private readonly motionTarget = signal<'shown' | 'hidden'>('hidden');
  readonly target = this.motionTarget.asReadonly();
  readonly animating = this.motion.animating;
  tabLabel({ content }: WorkspaceTab): string {
    if (!('threadId' in content)) return content.kind;
    const thread = this.conversations.items().find(item => item.threadId === content.threadId);
    const title = thread?.alias || thread?.profile.name || thread?.account || `#${content.threadId}`;
    return content.kind === 'quote-chain' ? `${title} · #${content.seq}` : title;
  }

  activateTab(tabId: TabId): void {
    const content = this.tabs().find(tab => tab.tabId === tabId)?.content;
    if (!content || content.kind === 'advanced-search') return;
    this.nav.openWorkspacePage(content);
    this.select(tabId, true);
  }

  private select(tabId: TabId, switchTab = false): void {
    const content = this.tabs().find(tab => tab.tabId === tabId)?.content;
    if (!content || content.kind === 'advanced-search') return;
    const host = this.tabHosts.get(tabId);
    if (!host) return;
    this.cancelPending();
    this.show();
    if (this.selectedTabId() === tabId && host.active() && host.show() && !host.idle()) return;
    const previous = this.pool.find(candidate => candidate.active());
    if (previous && previous !== host) previous.deactivate();
    const replace = switchTab && previous ? this.selectedTabId() : null;
    this.selectedTab.set(tabId);
    this.resumePresentation(replace);
    if (!host.active()) host.activate();
  }

  setTabMode(enabled: boolean): void {
    if (enabled === this.tabMode()) return;
    this.tabsEnabled.set(enabled);
    this.settingsOpen.set(false);
    this.nav.workspaceTabMode.set(enabled);
    if (this.target() === 'shown') this.resumePresentation();
  }

  setColumns(count: number): void {
    if (!this.columnOptions.includes(count) || count > this.columnLimit()) return;
    this.requestedColumns.set(count);
    this.settingsOpen.set(false);
    if (this.target() === 'shown') this.resumePresentation();
  }

  swipe?: Touch;
  beginSwipe(event: TouchEvent): void {
    this.swipe = this.compact && this.tabMode() && event.touches.length === 1 &&
      !(event.target as Element).closest('app-chat-input, button, input, textarea, [contenteditable]')
      ? event.touches[0] : undefined;
  }

  endSwipe(event: TouchEvent): void {
    const start = this.swipe;
    this.swipe = undefined;
    const end = event.changedTouches[0];
    if (!start || !end || start.identifier !== end.identifier || !this.tabMode()) return;
    const dx = end.clientX - start.clientX;
    if (Math.abs(dx) < Math.max(60, Math.abs(end.clientY - start.clientY) * 2)) return;
    const index = this.tabs().findIndex(tab => tab.tabId === this.selectedTabId());
    const tab = this.tabs()[index + (dx < 0 ? 1 : -1)];
    if (tab) this.activateTab(tab.tabId);
  }

  readonly dividers = signal<number[]>([]);
  private readonly widths = new Map<number, number[]>();
  private drag?: { pointer: number; index: number; origin: number; count: number; element: HTMLElement };

  private edgesFor(count: number): number[] {
    return columnEdges(count, this.body()?.nativeElement.clientWidth ?? 0, this.widths.get(count));
  }

  private placePanes(): void {
    const edges = this.edgesFor(this.visible.length);
    this.dividers.set(edges.slice(1, -1));
    for (const [id, host] of this.tabHosts) {
      this.panes.get(host)?.place(this.visible.indexOf(id), edges);
    }
  }

  private moveDivider(index: number, position: number): void {
    const count = this.visible.length;
    const spare = (this.body()?.nativeElement.clientWidth ?? 0) - count * MIN_PANE_WIDTH;
    if (spare <= 0 || index <= 0 || index >= count) return;
    const ratios = this.widths.get(count) ?? Array.from({ length: count + 1 }, (_, i) => i / count);
    const target = (position - index * MIN_PANE_WIDTH) / spare;
    ratios[index] = Math.max(ratios[index - 1], Math.min(ratios[index + 1], target));
    this.widths.set(count, ratios);
    this.placePanes();
  }

  startDrag(event: PointerEvent, index: number): void {
    const body = this.body()?.nativeElement;
    if (!body || this.drag || event.button !== 0 || this.animating()) return;
    const element = event.currentTarget as HTMLElement;
    element.setPointerCapture(event.pointerId);
    const origin = event.clientX - body.clientWidth * this.dividers()[index - 1] / 100;
    this.drag = { pointer: event.pointerId, index, origin, count: this.visible.length, element };
    this.publishGeometry();
  }

  moveDrag(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || drag.pointer !== event.pointerId || drag.count !== this.visible.length) return;
    this.moveDivider(drag.index, event.clientX - drag.origin);
  }

  endDrag(event?: PointerEvent): void {
    const drag = this.drag;
    if (!drag || (event && event.pointerId !== drag.pointer)) return;
    this.drag = undefined;
    if (drag.element.hasPointerCapture(drag.pointer)) drag.element.releasePointerCapture(drag.pointer);
    this.publishGeometry();
  }

  resizeKey(event: KeyboardEvent, index: number): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const width = this.body()!.nativeElement.clientWidth;
    const position = this.dividers()[index - 1] * width / 100;
    this.moveDivider(index, position + (event.key === 'ArrowLeft' ? -24 : 24));
    this.publishGeometry();
  }

  resetWidths(): void {
    this.widths.delete(this.visible.length);
    this.placePanes();
    this.publishGeometry();
  }

  private resumePresentation(replace: TabId | null = null): void {
    this.endDrag();
    this.visible = arrangePanes(this.tabs().map(t => t.tabId), this.visible, this.columns(), this.selectedTabId(), replace);
    this.placePanes();
    for (const [id, host] of this.tabHosts) {
      const index = this.visible.indexOf(id);
      const show = index >= 0;
      const idle = !show && !this.tabMode();
      if (host.show() !== show || host.idle() !== idle) host.setPresentation(show, idle);
    }
    this.publishGeometry();
    this.syncComposers();
  }

  private syncComposers(): void {
    for (const [host, pane] of this.panes) {
      pane.composer.setPaneVisible(host.show() && !host.idle());
      pane.composer.setWorkspaceVisible(this.settled && (!pane.composer.isNative || host.show()));
    }
  }

  private suspendPresentation(): void {
    this.endDrag();
    this.motionTarget.set('hidden');
    this.settled = false;
    for (const pane of this.panes.values()) pane.composer.setWorkspaceVisible(false);
    this.cancelPending();
    this.pool.find(host => host.active())?.deactivate();
    for (const host of this.tabHosts.values()) host.setPresentation(host.show(), true);
  }

  private resizeTimer?: ReturnType<typeof setTimeout>;

  private publishGeometry(): void {
    const body = this.body()?.nativeElement;
    if (!body || this.animating()) return;
    for (const [host, pane] of this.panes) {
      if (host.show()) pane.composer.setWorkspaceGeometry(pane.element.getBoundingClientRect(), !this.drag && this.resizeTimer === undefined);
    }
  }

  show(): void {
    this.motionTarget.set('shown');
    // A hide and synchronous switch can coalesce before the motion effect runs.
    if (!this.animating() && this.motion.currentProgress() === 1) this.settled = true;
  }

  hide(): void {
    this.suspendPresentation();
    // Hiding is not tab closure and must not erase tab restoration inputs.
    this.nav.closeChat();
  }

  private hideImmediately(): void {
    this.suspendPresentation();
    // Explicit snap also cancels an in-flight animation when target is already hidden.
    this.motion.update(false, false);
    this.underlayMotion.update(false, false);
    this.globalDialogs?.notifyPlaneMotion(false);
    this.nav.closeChat();
  }
  closeTab(tabId: TabId): void {
    const tabs = this.tabs();
    const index = tabs.findIndex(tab => tab.tabId === tabId);
    if (index < 0) return;
    const host = this.tabHosts.get(tabId);
    const remaining = tabs.filter(tab => tab.tabId !== tabId);
    this.tabHosts.delete(tabId);
    this.tabRecords.set(remaining);
    const wasSelected = this.selectedTabId() === tabId;
    if (wasSelected) this.selectedTab.set(null);
    // Last-tab closure snaps presentation independently of host teardown.
    if (!remaining.length) this.hideImmediately();
    if (host) this.pool.destroy(host);
    if (wasSelected && remaining.length) {
      this.activateTab(remaining[Math.min(index, remaining.length - 1)].tabId);
    } else if (remaining.length && this.target() === 'shown') this.resumePresentation();
  }

  handleBack(): boolean {
    if (this.target() === 'hidden') return false;
    const active = this.pool.find(host => host.active());
    if (active?.handleBack()) return true;
    this.hide();
    return true;
  }

  constructor() {
    effect(onCleanup => {
      const body = this.body()?.nativeElement;
      if (!body) return;
      let width = body.offsetWidth;
      let height = body.offsetHeight;
      const resize = () => {
        const limit = !this.singleNativeSurface && this.layout.mode() !== 'compact'
          ? Math.max(1, Math.min(this.pool.capacity, Math.floor(width / MIN_PANE_WIDTH))) : 1;
        if (limit !== this.columnLimit()) {
          this.columnLimit.set(limit);
          if (this.target() === 'shown') this.resumePresentation();
        } else {
          this.placePanes();
          this.publishGeometry();
        }
      };
      this.layout.mode();
      untracked(resize);
      const observer = new ResizeObserver(() => {
        if (width === body.offsetWidth && height === body.offsetHeight) return;
        width = body.offsetWidth;
        height = body.offsetHeight;
        clearTimeout(this.resizeTimer);
        this.resizeTimer = setTimeout(() => {
          this.resizeTimer = undefined;
          this.publishGeometry();
        }, 100);
        resize();
      });
      observer.observe(body);
      onCleanup(() => {
        observer.disconnect();
        clearTimeout(this.resizeTimer);
        this.resizeTimer = undefined;
      });
    });
    this.destroyRef.onDestroy(inject(AppBackDispatcherService).registerWorkspace(() => this.handleBack()));
    inject(SessionLifecycleService).ended$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.hideImmediately();
      this.tabHosts.clear();
      this.visible = [];
      this.widths.clear();
      this.dividers.set([]);
      this.requestedColumns.set(1);
      this.settingsOpen.set(false);
      this.tabRecords.set([]);
      this.selectedTab.set(null);
      this.tabsEnabled.set(false);
      this.nav.workspaceTabMode.set(false);
      this.pool.destroyAll();
    });
    if (this.globalDialogs) {
      this.destroyRef.onDestroy(this.globalDialogs.registerBasePlane(this.basePlane));
    }
    this.destroyRef.onDestroy(() => this.cancelPending());
    this.destroyRef.onDestroy(() => this.motion.destroy());
    this.destroyRef.onDestroy(() => this.underlayMotion.destroy());
    this.destroyRef.onDestroy(() => this.pool.destroyAll());
    effect(() => {
      const page = this.nav.workspacePage();
      if (!page) {
        untracked(() => this.suspendPresentation());
        return;
      }
      if (!this.hosts()) return;
      if (page.kind === 'quote-chain' || page.kind === 'forward') {
        untracked(() => this.open(page));
        return;
      }
      const findThread = () => this.conversations.items().find(item => item.threadId === page.threadId);
      const thread = untracked(findThread);
      if (!thread) {
        // Cold links wait for the committed conversation list, not a synthetic boundary.
        this.conversations.items();
        untracked(() => {
          // A pending frame belongs to the previous destination. Do not keep
          // its binding alive while waiting for the next conversation record.
          this.cancelPending();
          this.beginPreparation();
        });
        return;
      }
      untracked(() => {
        this.open({ ...page, readSeq: thread.lastReadSeq ?? null });
      });
    });
    effect(() => {
      if (!this.panel()) return;
      const compact = this.layout.mode() === 'compact';
      const open = this.target() === 'shown';
      if (open && this.preparing()) return;
      // Snap on mount and at breakpoints, including a slide interrupted by desktop.
      const animated = this.compact && compact && !prefersReducedMotion();
      this.compact = compact;
      if (!compact) this.underlayMotion.update(false, false);
      untracked(() => {
        const fromProgress = this.motion.currentProgress();
        const targetProgress = open ? 1 : 0;
        const durationMs = animated
          ? (open ? OVERLAY_OPEN_DURATION_MS : OVERLAY_CLOSE_DURATION_MS) *
            Math.abs(targetProgress - fromProgress)
          : undefined;
        this.motion.update(open, animated, () => {
          if (open !== (this.target() === 'shown')) return;
          if (!open) {
            for (const host of this.tabHosts.values()) host.setPresentation(false, true);
            this.globalDialogs?.notifyPlaneMotion(false);
            return;
          }
          this.settled = true;
          this.publishGeometry();
          this.syncComposers();
        });
        this.globalDialogs?.notifyPlaneMotion(animated, durationMs);
      });
    });
  }
}
