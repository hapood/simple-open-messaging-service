import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import { CompactOverlayMotion } from '../home-shell/compact-overlay-motion';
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
      <div class="workspace-body">
        <!-- TODO: Workspace mounts actual typed Chatbox refs here; no pane/slot layer. -->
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
  `],
})
export class WorkspaceComponent {
  private readonly nav = inject(NavStateMachineService);
  private readonly layout = inject(LayoutService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  private readonly activation = inject(ChatboxActivationService);
  readonly pool = new WorkspacePool();
  private readonly tabRecords = signal<readonly WorkspaceTab[]>([]);
  readonly tabs = this.tabRecords.asReadonly();
  private readonly tabHosts = new Map<TabId, ChatboxHostRef>();
  private readonly tabsEnabled = signal(false);
  readonly tabMode = this.tabsEnabled.asReadonly();
  private readonly selectedTab = signal<TabId | null>(null);
  readonly selectedTabId = this.selectedTab.asReadonly();
  private readonly motion = signal<CompactOverlayMotion | null>(null);
  /** Presentation destination is independent of navigation and tab activation. */
  private readonly motionTarget = signal<'shown' | 'hidden'>('hidden');
  readonly target = this.motionTarget.asReadonly();
  readonly animating = computed(() => this.motion()?.animating() ?? false);
  private depthContribution = 0;
  private readonly depth = inject(NavigationDepth);
  // TODO: Derive tab labels from conversation/search/forward metadata without
  // copying that metadata into restoration records.

  // TODO: Drive whole-composer visibility (Web/native) directly from target: hidden
  // hides immediately; shown reveals immediately when otherwise eligible. Do not
  // wait for motion completion or use animating/progress. Target reversal applies now.
  // Preserve independent dialog/avoidance eligibility; do not briefly reveal beneath it.
  // Hiding freezes composer presentation without clearing text. File-paste resources
  // belong to Chatbox dialogs and follow dialog destruction/rebind, not composer
  // takeover. Workspace stops owners first and performs final fallback cleanup LAST;
  // do not retain a separate paste queue or duplicate dialog resource ownership.
  // Keep draft persistence on the composer's blur/save exit, not an edit scheduler.
  // Restore once per session, never on repeated activation; no draft copies in tabs.
  activateTab(tabId: TabId): void {
    // TODO: Implement the shared switch contract in both modes. Missing tabs fail;
    // non-tab mode moves the target to slot zero without enabling tabs. Restore
    // evicted hosts and replace the active-content URL without replaying open effects.
    if (!this.tabs().some(tab => tab.tabId === tabId)) return;
    const host = this.tabHosts.get(tabId);
    if (!host) {
      // TODO: Recreate an evicted tab from its typed restoration input, then activate.
      throw new Error('TODO: restore tab Chatbox');
    }
    this.selectedTab.set(tabId);
    host.activate();
    this.pool.touch(host);
    // No open intent, read-position rewrite or presentation target change.
  }

  setTabMode(enabled: boolean): void {
    if (enabled === this.tabMode()) return;
    // TODO: On exit retain only the actual active host found by info-reference
    // identity; destroy others. No active host means retain none. Save composer
    // context before cleanup, and reconcile descriptors without waiting for motion.
    throw new Error('TODO: implement tab-mode ownership transition');
  }
  show(): void {
    this.motionTarget.set('shown');
  }

  hide(): void {
    this.motionTarget.set('hidden');
    // TODO: Apply exit binding/composer policy independently of animation completion.
    // Hiding is not tab closure and must not erase tab restoration inputs.
    this.nav.closeChat();
  }

  private hideImmediately(): void {
    this.motionTarget.set('hidden');
    // Explicit snap also cancels an in-flight animation when target is already hidden.
    this.motion()?.update(this.layout.mode(), false, true);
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
    this.destroyRef.onDestroy(() => this.motion()?.destroy());
    this.destroyRef.onDestroy(() => this.submitPresentationDepth(0));
    effect(() => {
      const contribution = this.layout.mode() === 'compact' && this.target() === 'shown' ? 1 : 0;
      untracked(() => this.submitPresentationDepth(contribution));
    });
    this.destroyRef.onDestroy(() => this.pool.destroyAll());
    effect(() => {
      const page = this.nav.workspacePage();
      untracked(() => {
        if (page) {
          // Presentation and content navigation proceed independently: no ready gate.
          this.show();
          // TODO: Navigation must supply complete WorkspaceTabContent: thread read
          // position, search identity/initial content, or forward root + target IDs.
          // Existing-target opens use the assigned tab; explicit thread reopen updates
          // its read boundary and jumps. Otherwise tab mode appends; non-tab mode
          // replaces the current descriptor with a NEW tab identity (or creates first).
          // Acquire the actual Chatbox independently: only chat-to-chat can rebind;
          // all other cross-content replacements destroy/recreate. Never cast a
          // partial page to restoration input or invent missing read/search values.
          throw new Error('TODO: connect typed workspace open intents');
        } else {
          this.motionTarget.set('hidden');
        }
      });
    });
    effect(() => {
      const element = this.panel()?.nativeElement;
      const mode = this.layout.mode();
      const target = this.target();
      if (!element) return;
      untracked(() => {
        let motion = this.motion();
        if (!motion) {
          motion = new CompactOverlayMotion((progress, compact) => {
          element.style.transform = compact ? `translate3d(${(1 - progress) * 100}%,0,0)` : 'none';
          element.style.visibility = progress > 0 ? 'visible' : 'hidden';
          element.style.pointerEvents = progress > 0 ? 'auto' : 'none';
          }, () => {}, () => this.layout.freezeReflow(), () => this.layout.thawReflow());
          this.motion.set(motion);
        }
        // Desktop applies the destination immediately, including a compact-to-desktop
        // change during travel. This workspace policy does not alter other overlays.
        motion.update(mode, target === 'shown', mode !== 'compact' || prefersReducedMotion());
      });
    });
  }
}
