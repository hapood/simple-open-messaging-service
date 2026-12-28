import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { afterRenderEffect, ViewContainerRef } from '@angular/core';
import { ConversationService } from '../../services/conversation.service';
import { ChatboxComponent } from '../message-thread/chatbox.component';
import { ComposerActivation } from '../message-thread/composer-activation';
import { ChatInputComponent } from '../../lib/chat-input/chat-input.component';
import { KbdOffsetDirective } from '../../directives/kbd-offset.directive';
import type { ConversationBindingInput } from '../message-thread/chat-surface-lifecycle';

type MountedContent = ConversationBindingInput | QuoteChainTabContent;
import { QuoteChainChatboxComponent } from '../quote-chain/quote-chain-chatbox.component';
import type { QuoteChainTabContent } from '../../services/workspace-tab';
import { uuid } from '../../lib/uuid';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import { OverlayMotion } from '../../lib/overlay-motion';
import { LayoutService } from '../../services/layout.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import type { ChatboxHostRef } from '../message-thread/chatbox-host.contract';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { prefersReducedMotion } from '../../lib/motion-utils';
import { WorkspacePool } from '../../services/workspace-pool';
import type { TabId, WorkspaceTab } from '../../services/workspace-tab';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import { NavigationDepth } from '../../services/navigation-depth.service';

/** Owns workspace instances/presentation and workspace-relative composer hosting. */
@Component({
  selector: 'app-workspace',
  providers: [ComposerActivation],
  imports: [ChatInputComponent, KbdOffsetDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="shield" [class.blocking]="target() === 'shown' || animating()"></div>
    <div class="panel" #panel>
      <header class="workspace-controls">
        <button type="button" (click)="handleBack()">Back</button>
        <button type="button" [attr.aria-pressed]="tabMode()" (click)="setTabMode(!tabMode())">Tabs</button>
      </header>
      @if (tabMode()) {
        <div class="tabs" role="tablist">
          @for (tab of tabs(); track tab.tabId) {
            <div class="tab">
              <button type="button" role="tab" [attr.aria-selected]="tab.tabId === selectedTabId()" (click)="activateTab(tab.tabId)">{{ tab.content.kind }}</button>
              <button type="button" aria-label="Close tab" (click)="closeTab(tab.tabId)">×</button>
            </div>
          }
        </div>
      }
      <div class="workspace-body" #body>
        <ng-container #hosts />
        <div #safeArea class="safe-area" aria-hidden="true"></div>
        @if (!composer.isNative) {
          @let ctx = composer.context();
          <app-chat-input appKbdOffset
            [class.away]="!composer.visible()"
            [attr.aria-hidden]="!composer.visible()"
            [attr.inert]="composer.interactive() ? null : ''"
            [mentionsEnabled]="ctx?.mentionsEnabled ?? false"
            [memberSearch]="ctx?.memberSearch"
            [dialogs]="ctx?.dialogs"
            [lifecycle]="ctx?.lifecycle"
            [active]="composer.interactive"
            [enabled]="ctx?.enabled ?? false"
            [threadId]="ctx?.binding?.threadId"
            [contextId]="ctx?.contextId"
            (composerInput)="composer.input($event.contextId, $event.event)" />
        }
      </div>
    </div>
  `,
  styles: [`
    :host { display:flex; flex:1 1 auto; min-width:0; min-height:0; position:relative; pointer-events:none; }
    .panel,.shield { position:absolute; inset:0; min-height:0; min-width:0; }
    .shield.blocking { pointer-events:auto; }
    .panel { display:flex; flex-direction:column; visibility:hidden; background:var(--app-chat-pane-bg); contain:layout paint style; }
    .panel.moving { will-change:transform; box-shadow:-8px 0 24px rgb(0 0 0 / 14%); }
    .workspace-controls { display:flex; height:40px; flex:0 0 40px; }
    button { height:40px; padding:0 12px; line-height:24px; border:0; background:transparent; color:inherit; }
    .tabs { display:flex; height:40px; flex:0 0 40px; overflow-x:auto; }
    .tab { display:flex; flex:none; height:40px; }
    [aria-selected=true] { box-shadow:inset 0 -2px var(--app-brand); }
    app-chat-input { position:absolute; inset-inline:0; bottom:0; z-index:4; --kbd-lift-effective:max(0px, var(--kbd-lift, 0px) - var(--soms-safe-bottom, 0px)); }
    .safe-area { position:absolute; visibility:hidden; width:0; height:var(--soms-safe-bottom, 0px); }
    app-chat-input.away { visibility:hidden; pointer-events:none; }
    app-chat-input[inert] { filter:grayscale(1); }
    .workspace-body { position:relative; flex:1 1 auto; min-height:0; --soms-safe-top:0px; }
  `],
})
export class WorkspaceComponent {
  private readonly nav = inject(NavStateMachineService);
  private readonly layout = inject(LayoutService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  private readonly body = viewChild<ElementRef<HTMLElement>>('body');
  private readonly activation = inject(ChatboxActivationService);
  readonly composer = inject(ComposerActivation);
  private readonly editor = viewChild(ChatInputComponent);
  private readonly safeArea = viewChild<ElementRef<HTMLElement>>('safeArea');
  readonly pool = new WorkspacePool();
  private readonly tabRecords = signal<readonly WorkspaceTab[]>([]);
  readonly tabs = this.tabRecords.asReadonly();
  private readonly tabHosts = new Map<TabId, ChatboxHostRef>();
  private readonly hosts = viewChild('hosts', { read: ViewContainerRef });

  private readonly conversations = inject(ConversationService);

  private mount(tabId: TabId, page: MountedContent): ChatboxHostRef {
    const container = this.hosts();
    if (!container) throw new Error('Workspace is not mounted');
    const candidate = !this.tabMode() ? this.pool.oldest : this.pool.full ? this.pool.oldest : undefined;
    if (candidate instanceof ChatboxComponent && page.kind === 'chat') {
      candidate.bind(page);
      this.forgetHost(candidate);
      this.tabHosts.set(tabId, candidate);
      return candidate;
    }
    const ref = page.kind === 'chat' ? container.createComponent(ChatboxComponent) : container.createComponent(QuoteChainChatboxComponent);
    const host = ref.instance;
    try {
      if (host instanceof ChatboxComponent && page.kind === 'chat') {
        ref.changeDetectorRef.detectChanges();
        host.bind(page);
      } else if (host instanceof QuoteChainChatboxComponent && page.kind === 'quote-chain') {
        host.bind(page);
      } else throw new Error('Workspace content and host disagree');
      ref.changeDetectorRef.detectChanges();
      if (candidate) this.pool.destroy(candidate);
      this.pool.add(host);
      this.tabHosts.set(tabId, host);
      host.lifetime.addEventListener('abort', () => {
        this.forgetHost(host);
        if (!ref.hostView.destroyed) ref.destroy();
      }, { once: true });
      return host;
    } catch (error) {
      ref.destroy();
      throw error;
    }
  }

  private forgetHost(host: ChatboxHostRef): void {
    for (const [id, assigned] of this.tabHosts) {
      if (assigned === host) this.tabHosts.delete(id);
    }
  }

  private open(page: MountedContent): void {
    const existing = this.tabs().find(({ content }) => page.kind === 'chat'
      ? content.kind === 'chat' && content.threadId === page.threadId
      : content.kind === 'quote-chain' && content.threadId === page.threadId && content.seq === page.seq);
    if (existing) {
      const host = this.tabHosts.get(existing.tabId);
      const reopen = page.kind === 'chat' && this.nav.chatOpenIntent() !== 'switch';
      if (reopen) this.tabRecords.update(tabs => tabs.map(tab => tab === existing ? { ...tab, content: page } : tab));
      this.select(existing.tabId);
      if (reopen && host instanceof ChatboxComponent) host.reopen(page.readSeq);
      return;
    }
    const tabId = uuid() as TabId;
    this.mount(tabId, page);
    this.tabRecords.set([...(this.tabMode() ? this.tabs() : []), { tabId, content: page }]);
    this.select(tabId);
  }
  private readonly tabsEnabled = signal(false);
  readonly tabMode = this.tabsEnabled.asReadonly();
  private readonly selectedTab = signal<TabId | null>(null);
  readonly selectedTabId = this.selectedTab.asReadonly();
  private compact = false;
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
        element.style.pointerEvents = visible ? 'auto' : 'none';
      },
    },
    () => this.layout.freezeReflow(),
    () => this.layout.thawReflow(),
  );
  /** Presentation destination is independent of navigation and tab activation. */
  private readonly motionTarget = signal<'shown' | 'hidden'>('hidden');
  readonly target = this.motionTarget.asReadonly();
  readonly animating = this.motion.animating;
  private depthContribution = 0;
  private readonly depth = inject(NavigationDepth);
  // TODO: Derive tab labels from conversation/search/forward metadata without
  // copying that metadata into restoration records.

  activateTab(tabId: TabId): void {
    const content = this.tabs().find(tab => tab.tabId === tabId)?.content;
    if (!content || (content.kind !== 'chat' && content.kind !== 'quote-chain')) return;
    this.nav.openWorkspacePage(content);
    this.select(tabId);
  }

  private select(tabId: TabId): void {
    const content = this.tabs().find(tab => tab.tabId === tabId)?.content;
    if (!content || (content.kind !== 'chat' && content.kind !== 'quote-chain')) return;
    const host = this.tabHosts.get(tabId) ?? this.mount(tabId, content);
    const previous = this.pool.find(candidate => candidate.active());
    if (previous && previous !== host) previous.deactivate();
    this.selectedTab.set(tabId);
    if (!host.active()) host.activate();
    this.pool.touch(host);
  }

  setTabMode(enabled: boolean): void {
    if (enabled === this.tabMode()) return;
    this.tabsEnabled.set(enabled);
    this.nav.workspaceTabMode.set(enabled);
    if (enabled) return;
    const info = this.activation.active();
    const keep = this.tabs().find(tab => this.tabHosts.get(tab.tabId)?.info === info);
    for (const [id, host] of this.tabHosts) {
      if (id !== keep?.tabId) this.pool.destroy(host);
    }
    this.tabRecords.set(keep ? [keep] : []);
    this.selectedTab.set(keep?.tabId ?? null);
  }
  private resizeTimer?: ReturnType<typeof setTimeout>;

  private publishGeometry(): void {
    const body = this.body()?.nativeElement;
    if (!body || this.animating()) return;
    this.composer.setWorkspaceGeometry(body.getBoundingClientRect(), this.resizeTimer === undefined);
  }

  show(): void {
    this.motionTarget.set('shown');
  }

  hide(): void {
    this.motionTarget.set('hidden');
    this.composer.setWorkspaceVisible(false);
    // Hiding is not tab closure and must not erase tab restoration inputs.
    this.nav.closeChat();
  }

  private hideImmediately(): void {
    this.motionTarget.set('hidden');
    this.composer.setWorkspaceVisible(false);
    // Explicit snap also cancels an in-flight animation when target is already hidden.
    this.motion.update(false, false);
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
    }
  }

  private submitPresentationDepth(contribution: number): void {
    const delta = contribution - this.depthContribution;
    if (delta === 0) return;
    this.depth.adjust(delta);
    this.depthContribution = contribution;
  }

  handleBack(): boolean {
    if (this.target() === 'hidden') return false;
    const activeInfo = this.activation.active();
    const active = this.pool.find(host => host.info === activeInfo);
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
      untracked(() => this.publishGeometry());
      const observer = new ResizeObserver(() => {
        if (width === body.offsetWidth && height === body.offsetHeight) return;
        width = body.offsetWidth;
        height = body.offsetHeight;
        clearTimeout(this.resizeTimer);
        this.resizeTimer = setTimeout(() => {
          this.resizeTimer = undefined;
          this.publishGeometry();
        }, 100);
        this.publishGeometry();
      });
      observer.observe(body);
      onCleanup(() => {
        observer.disconnect();
        clearTimeout(this.resizeTimer);
        this.resizeTimer = undefined;
      });
    });
    effect(onCleanup => {
      const editor = this.editor();
      const area = this.safeArea()?.nativeElement;
      if (area) onCleanup(untracked(() => this.composer.mount(area, editor)));
    });
    afterRenderEffect(() => {
      const id = this.editor()?.contextId();
      if (id) untracked(() => this.composer.measureWeb(id));
    });
    this.destroyRef.onDestroy(inject(AppBackDispatcherService).registerWorkspace(() => this.handleBack()));
    inject(SessionLifecycleService).ended$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.hideImmediately();
      this.tabHosts.clear();
      this.tabRecords.set([]);
      this.selectedTab.set(null);
      this.tabsEnabled.set(false);
      this.nav.workspaceTabMode.set(false);
      this.pool.destroyAll();
    });
    this.destroyRef.onDestroy(() => this.motion.destroy());
    this.destroyRef.onDestroy(() => this.submitPresentationDepth(0));
    effect(() => {
      const contribution = this.layout.mode() === 'compact' && this.target() === 'shown' ? 1 : 0;
      untracked(() => this.submitPresentationDepth(contribution));
    });
    this.destroyRef.onDestroy(() => this.pool.destroyAll());
    effect(() => {
      const page = this.nav.workspacePage();
      if (!page || page.kind === 'forward') {
        untracked(() => {
          this.motionTarget.set('hidden');
          this.composer.setWorkspaceVisible(false);
          this.pool.find(host => host.active())?.deactivate();
        });
        return;
      }
      if (!this.hosts()) return;
      if (page.kind === 'quote-chain') {
        untracked(() => { this.open(page); this.show(); });
        return;
      }
      const findThread = () => this.conversations.items().find(item => item.threadId === page.threadId);
      const thread = untracked(findThread);
      if (!thread) {
        // Cold links wait for the committed conversation list, not a synthetic boundary.
        this.conversations.items();
        untracked(() => this.pool.find(host => host.active())?.deactivate());
        return;
      }
      untracked(() => {
        this.open({ ...page, readSeq: thread.lastReadSeq ?? null });
        this.show();
      });
    });
    effect(() => {
      if (!this.panel()) return;
      const compact = this.layout.mode() === 'compact';
      const open = this.target() === 'shown';
      // Snap on mount and at breakpoints, including a slide interrupted by desktop.
      const animated = this.compact && compact && !prefersReducedMotion();
      this.compact = compact;
      untracked(() => this.motion.update(open, animated, () => {
        if (!open || this.target() !== 'shown') return;
        this.publishGeometry();
        this.composer.setWorkspaceVisible(true);
      }));
    });
  }
}
