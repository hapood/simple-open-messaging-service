import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import { WorkspaceBackScope, WorkspacePanelBinding } from '../../services/workspace-back';
import { ChatPaneComponent } from '../desktop/chat-pane/chat-pane.component';
import { ForwardDetailComponent } from '../forward-detail/forward-detail.component';
import { CompactOverlayMotion } from '../home-shell/compact-overlay-motion';
import { LayoutService } from '../../services/layout.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import { ConversationListService } from '../../services/conversation-list.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { prefersReducedMotion } from '../../lib/motion-utils';
import { WorkspacePool, type TabId, type WorkspacePanel, type WorkspaceTabContent } from '../../services/workspace-pool';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';

/** Owns workspace instances and presentation, but never composer DOM or domain bindings. */
@Component({
  selector: 'app-chatbox-wrapper',
  imports: [ChatPaneComponent, ForwardDetailComponent, WorkspacePanelBinding],
  providers: [WorkspaceBackScope],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="shield" [class.blocking]="wrapperState() !== 'hidden'"></div>
    <div class="panel" #panel>
      <header class="workspace-controls">
        <button type="button" (click)="handleBack()">Back</button>
        <button type="button" [attr.aria-pressed]="tabMode()" (click)="setTabMode(!tabMode())">Tabs</button>
      </header>
      @if (tabMode()) {
        <div class="tabs" role="tablist">
          @for (tab of tabs(); track tab.tabId) {
            <div class="tab">
              <button type="button" role="tab" [attr.aria-selected]="tab.tabId === selectedTabId()" (click)="activateTab(tab.tabId)">{{ tab.label }}</button>
              <button type="button" aria-label="Close tab" (click)="closeTab(tab.tabId)">×</button>
            </div>
          }
        </div>
      }
      <div class="workspace-body">
        <app-chat-pane [slots]="slots()" [frontSlotId]="frontSlotId()"
          [workspaceTabsVisible]="tabMode()" [suspended]="closing()"
          [retainOnClose]="closing()" (workspaceDraft)="rememberDraft($event)" />
        @for (slot of forwardSlots(); track slot.instance) {
          <app-forward-detail #forward [workspacePanel]="slot.instance" [panelBackHandler]="forward" class="forward-page" [class.front]="slot.instance.tabId === selectedTabId()"
            [workspaceActive]="slot.instance.isActive" [inert]="!slot.instance.isActive()" [page]="slot.page"
            />
        }
      </div>
    </div>
  `,
  styles: [`
    :host { display:flex; flex:1 1 auto; min-width:0; min-height:0; position:relative; pointer-events:none; }
    .panel,.shield { position:absolute; inset:0; min-height:0; min-width:0; }
    .shield.blocking { pointer-events:auto; }
    .panel { display:flex; flex-direction:column; visibility:hidden; background:var(--app-chat-pane-bg); }
    .workspace-controls { display:flex; height:40px; flex:0 0 40px; }
    button { height:40px; padding:0 12px; line-height:24px; border:0; background:transparent; color:inherit; }
    .tabs { display:flex; height:40px; flex:0 0 40px; overflow-x:auto; }
    .tab { display:flex; flex:none; height:40px; }
    [aria-selected=true] { box-shadow:inset 0 -2px var(--app-brand); }
    .workspace-body { position:relative; flex:1 1 auto; min-height:0; }
    app-chat-pane,.forward-page { position:absolute; inset:0; }
    .forward-page { visibility:hidden; pointer-events:none; }
    .forward-page.front { visibility:visible; pointer-events:auto; }
  `],
})
export class ChatboxWrapperComponent {
  private readonly nav = inject(NavStateMachineService);
  private readonly layout = inject(LayoutService);
  private readonly conversations = inject(ConversationListService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  readonly pool = new WorkspacePool(inject(ChatboxActivationService));
  private readonly revision = signal(0);
  private motion?: CompactOverlayMotion;
  readonly wrapperState = computed(() => { this.revision(); return this.pool.wrapperState; });
  readonly tabMode = computed(() => { this.revision(); return this.pool.tabMode; });
  readonly selectedTabId = computed(() => { this.revision(); return this.pool.selectedTabId; });
  readonly closing = computed(() => this.wrapperState() === 'closing' || this.wrapperState() === 'hidden');
  readonly businessActive = computed(() => { this.revision(); return this.pool.panels.some(panel => panel.isActive() && this.pool.tabs.find(tab => tab.tabId === panel.tabId)?.content.page.kind === 'chat'); });
  readonly tabs = computed(() => {
    this.revision();
    const items = this.conversations.items();
    return this.pool.tabs.map(tab => {
      const page = tab.content.page;
      const item = page.kind === 'chat' ? items.find(item => item.threadId === page.threadId) : undefined;
      return { ...tab, label: item?.alias || item?.account || (page.kind === 'chat' ? String(page.threadId) : 'Forwarded records') };
    });
  });
  readonly slots = computed(() => {
    this.revision();
    return this.pool.panels.flatMap(instance => {
      const page = this.pool.tabs.find(tab => tab.tabId === instance.tabId)?.content.page;
      return page?.kind === 'chat' ? [{ id: this.instanceId(instance), threadId: page.threadId, instance }] : [];
    });
  });
  readonly forwardSlots = computed(() => {
    this.revision();
    return this.pool.panels.flatMap(instance => {
      const page = this.pool.tabs.find(tab => tab.tabId === instance.tabId)?.content.page;
      return page?.kind === 'forward' ? [{ instance, page }] : [];
    });
  });
  readonly frontSlotId = computed(() => {
    this.revision();
    const candidates = this.pool.panels.filter(panel => panel.tabId === this.pool.selectedTabId);
    const panel = candidates.find(panel => panel.state !== 'preDestroy') ?? candidates[0];
    return panel ? this.instanceId(panel) : undefined;
  });

  private instanceId(panel: WorkspacePanel): number {
    return panel.instanceId;
  }

  private publish(): void {
    // preDestroy retains an unbound host; only explicit pool destruction removes it.
    this.nav.workspaceTabMode.set(this.pool.tabMode);
    this.revision.update(value => value + 1);
  }

  rememberDraft(draft: { threadId: number; plainText: string }): void {
    const tab = this.pool.tabs.find(tab => tab.content.page.kind === 'chat' && tab.content.page.threadId === draft.threadId);
    const panel = this.pool.panels.find(panel => panel.tabId === tab?.tabId && panel.state !== 'preDestroy');
    if (tab && panel && tab.content.page.kind === 'chat') {
      this.updateTabState(panel)({ page: tab.content.page, state: { ...tab.content.state, draft: draft.plainText } });
    }
  }

  updateTabState(panel: WorkspacePanel): (content: WorkspaceTabContent) => void {
    const update = this.pool.bindUpdateTabState(panel);
    return content => { update(content); this.publish(); };
  }
  activateTab(tabId: TabId): void {
    const tab = this.pool.tabs.find(tab => tab.tabId === tabId);
    if (!tab || tab.content.page.kind === 'advanced-search') return;
    this.pool.activateTab(tabId);
    this.publish();
    this.nav.openWorkspacePage(tab.content.page);
  }
  setTabMode(enabled: boolean): void { this.pool.setTabMode(enabled); this.publish(); }
  hide(): void { this.nav.closeChat(); }
  closeTab(tabId: TabId): void {
    this.pool.closeTab(tabId);
    this.publish();
    const selected = this.pool.selectedTabId;
    if (selected) this.activateTab(selected);
    else this.nav.closeChat();
  }

  private readonly backScope = inject(WorkspaceBackScope);

  handleBack(): boolean {
    if (!this.nav.workspacePage() || this.pool.wrapperState === 'hidden' || this.pool.wrapperState === 'closing') return false;
    const active = this.pool.panels.find(panel =>
      panel.tabId === this.pool.selectedTabId && panel.isActive());
    if (active && this.backScope.handleBack(active)) return true;
    this.hide();
    return true;
  }

  constructor() {
    this.destroyRef.onDestroy(inject(AppBackDispatcherService).registerWorkspace(() => this.handleBack()));
    inject(SessionLifecycleService).ended$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.pool.reset(); this.publish();
    });
    this.destroyRef.onDestroy(() => this.motion?.destroy());
    this.destroyRef.onDestroy(() => this.pool.reset());
    effect(() => {
      const page = this.nav.workspacePage();
      untracked(() => {
        if (page) this.pool.open({ page, state: {} } as WorkspaceTabContent);
        else this.pool.hide();
        this.publish();
      });
    });
    effect(() => {
      const element = this.panel()?.nativeElement;
      const mode = this.layout.mode();
      const state = this.wrapperState();
      if (!element) return;
      untracked(() => {
        this.motion ??= new CompactOverlayMotion((progress, compact) => {
          element.style.transform = compact ? `translate3d(${(1 - progress) * 100}%,0,0)` : 'none';
          element.style.visibility = progress > 0 ? 'visible' : 'hidden';
          element.style.pointerEvents = progress > 0 ? 'auto' : 'none';
          const token = this.pool.pendingMotion;
          if (token && progress === (token.destination === 'shown' ? 1 : 0)) {
            queueMicrotask(() => { this.pool.finishMotion(token); this.publish(); });
          }
        }, () => {}, () => this.layout.freezeReflow(), () => this.layout.thawReflow());
        this.motion.update(mode, state === 'opening' || state === 'shown', prefersReducedMotion());
      });
    });
  }
}
