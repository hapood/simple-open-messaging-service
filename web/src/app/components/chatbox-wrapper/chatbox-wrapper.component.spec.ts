import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ChatboxWrapperComponent } from './chatbox-wrapper.component';
import { LayoutService } from '../../services/layout.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import { ConversationListService } from '../../services/conversation-list.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import { GlobalDialogController } from '../../services/dialog-controller';
import { PanelDialogController } from '../../services/panel-dialog.service';
import { WorkspaceBackScope } from '../../services/workspace-back';
import type { WorkspacePage } from '../../services/workspace-page';

describe('integrated workspace owner', () => {
  async function setup() {
    const workspacePage = signal<WorkspacePage | undefined>(undefined);
    const ended$ = new Subject<void>();
    TestBed.configureTestingModule({
      imports: [ChatboxWrapperComponent],
      providers: [
        provideZonelessChangeDetection(),
        PanelDialogController,
        { provide: LayoutService, useValue: { mode: signal('expanded'), freezeReflow() {}, thawReflow() {} } },
        { provide: NavStateMachineService, useValue: { workspacePage, workspaceTabMode: signal(false), closeChat: () => workspacePage.set(undefined), openWorkspacePage: (page: WorkspacePage) => workspacePage.set(page) } },
        { provide: ConversationListService, useValue: { items: signal([]) } },
        { provide: SessionLifecycleService, useValue: { ended$ } },
      ],
    });
    TestBed.overrideComponent(ChatboxWrapperComponent, { set: { imports: [], template: '<div #panel></div>' } });
    const fixture = TestBed.createComponent(ChatboxWrapperComponent);
    await fixture.whenStable();
    return { fixture, host: fixture.componentInstance, workspacePage, ended$ };
  }

  it('routes global → active panel dialogs → internal back → workspace hide → fallback', async () => {
    const { fixture, host, workspacePage } = await setup();
    workspacePage.set({ kind: 'chat', threadId: 1 });
    await fixture.whenStable();
    host.ready(host.pool.panels[0]);
    const global = TestBed.inject(GlobalDialogController);
    const local = TestBed.inject(PanelDialogController);
    const dispatcher = TestBed.inject(AppBackDispatcherService);
    const scope = fixture.debugElement.injector.get(WorkspaceBackScope);
    let internal = true;
    const internalBack = vi.fn(() => { if (!internal) return false; internal = false; return true; });
    scope.register(host.pool.panels[0], { handleBack: () => local.handleBack() || internalBack() });
    const fallback = vi.fn(() => true);
    dispatcher.setFallback(fallback);
    const localId = local.open({ component: class {}, presentation: 'modal', desktopSize: 'standard', desktopHeight: 'content' });
    const localBack = vi.fn();
    local.ref(localId).register({ requestBack: localBack });
    const globalId = global.openEntry({ kind: 'dialog' });
    const globalBack = vi.fn();
    global.ref(globalId).register({ requestBack: globalBack });
    expect(dispatcher.handleBack()).toBe(true);
    expect(globalBack).toHaveBeenCalledOnce();
    expect(localBack).not.toHaveBeenCalled();
    global.close(globalId);
    expect(dispatcher.handleBack()).toBe(true);
    expect(localBack).toHaveBeenCalledOnce();
    expect(internalBack).not.toHaveBeenCalled();
    local.close(localId);
    expect(dispatcher.handleBack()).toBe(true);
    expect(workspacePage()).toBeDefined();
    expect(dispatcher.handleBack()).toBe(true);
    expect(workspacePage()).toBeUndefined();
    expect(fallback).not.toHaveBeenCalled();
    expect(dispatcher.handleBack()).toBe(true);
    expect(fallback).toHaveBeenCalledOnce();
  });

  it('delegates only to the selected active instance; ignored back prevents hiding', async () => {
    const { fixture, host, workspacePage } = await setup();
    workspacePage.set({ kind: 'chat', threadId: 1 });
    await fixture.whenStable();
    host.setTabMode(true);
    const first = host.pool.panels[0];
    host.ready(first);
    const scope = fixture.debugElement.injector.get(WorkspaceBackScope);
    const firstBack = vi.fn(() => true);
    scope.register(first, { handleBack: firstBack });
    expect(host.handleBack()).toBe(true);
    expect(workspacePage()).toBeDefined();
    workspacePage.set({ kind: 'chat', threadId: 2 });
    await fixture.whenStable();
    // The selected initializing panel has no active permission; the old idle panel must not run.
    expect(host.handleBack()).toBe(true);
    expect(firstBack).toHaveBeenCalledOnce();
    await fixture.whenStable();
    expect(host.handleBack()).toBe(false);
    expect(firstBack).toHaveBeenCalledOnce();
  });

  it('unregisters on destruction and rejects stale panel registrations', async () => {
    const { fixture, host, workspacePage } = await setup();
    workspacePage.set({ kind: 'chat', threadId: 1 });
    await fixture.whenStable();
    const panel = host.pool.panels[0];
    host.ready(panel);
    const scope = fixture.debugElement.injector.get(WorkspaceBackScope);
    const stale = vi.fn(() => true);
    const live = vi.fn(() => true);
    const unregister = scope.register(panel, { handleBack: stale });
    scope.register(panel, { handleBack: live });
    unregister();
    const dispatcher = TestBed.inject(AppBackDispatcherService);
    expect(dispatcher.handleBack()).toBe(true);
    expect(live).toHaveBeenCalledOnce();
    expect(stale).not.toHaveBeenCalled();
    fixture.destroy();
    expect(dispatcher.handleBack()).toBe(false);
    expect(live).toHaveBeenCalledOnce();
  });

  it('owns forward/chat selection and grants chat permissions only after readiness', async () => {
    const { fixture, host, workspacePage } = await setup();
    workspacePage.set({ kind: 'chat', threadId: 1 });
    await fixture.whenStable();
    const source = host.pool.selectedTabId!;
    expect(host.businessActive()).toBe(false);
    host.readySlot(host.frontSlotId()!);
    await fixture.whenStable();
    expect(host.businessActive()).toBe(true);
    workspacePage.set({ kind: 'forward', rootBundleId: 'a', bundleId: 'a', accessContext: { threadId: 1, seq: 2 } });
    await fixture.whenStable();
    expect(host.tabMode()).toBe(true);
    expect(host.pool.tabs).toHaveLength(2);
    expect(host.businessActive()).toBe(false);
    host.activateTab(source);
    await fixture.whenStable();
    expect(workspacePage()).toEqual({ kind: 'chat', threadId: 1 });
    expect(host.businessActive()).toBe(true);
  });

  it('hides a tab-mode workspace without losing instances; resets on session end', async () => {
    const { fixture, host, workspacePage, ended$ } = await setup();
    workspacePage.set({ kind: 'chat', threadId: 1 });
    await fixture.whenStable();
    host.setTabMode(true);
    const instance = host.pool.panels[0];
    host.hide();
    await fixture.whenStable();
    expect(host.wrapperState()).toBe('hidden');
    expect(host.pool.panels[0]).toBe(instance);
    expect(host.tabMode()).toBe(true);
    ended$.next();
    await fixture.whenStable();
    expect(host.pool.tabs).toEqual([]);
    expect(host.pool.panels).toEqual([]);
  });
});
