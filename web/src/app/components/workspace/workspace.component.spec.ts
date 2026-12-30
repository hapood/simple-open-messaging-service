import { signal } from '@angular/core';
import { Observable } from 'rxjs';
import { MsgService } from '../../services/message.service';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import { playgroundConfig } from '../../../playground/playground.config';
import { showcaseProviders } from '../../../playground/showcase-providers';
import { ShowcaseRuntime } from '../../../playground/showcase-runtime';
import { thread } from '../../../playground/fixtures';
import { GlobalDialogController } from '../../services/dialog-controller';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import { LayoutService } from '../../services/layout.service';
import { ConversationService } from '../../services/conversation.service';
import type { WorkspacePage } from '../../services/workspace-page';
import { WORKSPACE_CAPACITY, WorkspaceComponent } from './workspace.component';
import { ChatboxComponent } from '../message-thread/chatbox.component';
import { ComposerDraftService } from '../../services/composer-draft.service';
import { arrangePanes } from './workspace-layout';
import type { TabId } from '../../services/workspace-tab';

describe('workspace panes', () => {
  it('preserves visible focus order, replaces a selected column and inserts new threads on the left', () => {
    const tabs = ['a','b','c','d','e'] as TabId[];
    const [a,b,c,d] = tabs;
    expect(arrangePanes(tabs, [a,b,c], 3, b)).toEqual([a,b,c]);
    expect(arrangePanes(tabs, [a,b,c], 3, d, b)).toEqual([a,d,c]);
    expect(arrangePanes(tabs, [a,b,c], 3, d)).toEqual([d,a,b]);
    expect(arrangePanes(tabs, [a,b,c], 1, c)).toEqual([c]);
  });

  function setup(capacity = 5, mode = 'expanded') {
    const workspacePage = signal<WorkspacePage | undefined>(undefined);
    const nav = {
      workspacePage, searchOpen: signal(false), openChatCount: signal(1), chatOpenIntent: () => 'switch', workspaceTabMode: signal(false),
      openWorkspacePage: (page: WorkspacePage) => workspacePage.set(page),
      closeChat: () => workspacePage.set(undefined),
    };
    TestBed.configureTestingModule({ imports: [WorkspaceComponent], providers: [
      ...playgroundConfig.providers, ...showcaseProviders, GlobalDialogController,
      { provide: AppBackDispatcherService, useValue: { registerWorkspace: () => () => {} } },
      { provide: NavStateMachineService, useValue: nav },
      { provide: LayoutService, useValue: { mode: () => mode } },
      { provide: WORKSPACE_CAPACITY, useValue: capacity },
    ] });
    TestBed.inject(ShowcaseRuntime).reset(thread, []);
    const conversations = TestBed.inject(ConversationService);
    const items = [1, 2, 3, 4, 5, 6, 7].map(threadId => ({ ...thread, threadId, lastReadSeq: 0 }));
    vi.spyOn(conversations, 'items').mockReturnValue(items);
    const fixture = TestBed.createComponent(WorkspaceComponent);
    const workspace = fixture.componentInstance;
    fixture.nativeElement.style.cssText = 'width:1080px;height:600px;display:block';
    fixture.detectChanges();
    const navigate = (threadId: number) => {
      workspacePage.set({ kind: 'chat', threadId });
      fixture.detectChanges();
    };
    const active = () => workspace.pool.find(host => host.active());
    const open = async (threadId: number) => {
      navigate(threadId);
      await vi.waitFor(() => expect(active()?.info()).toMatchObject({ threadId }));
    };
    return { fixture, workspace, navigate, open, active, workspacePage };
  }

  it('cancels an interrupted forward fetch without evicting a visible chat', async () => {
    const { workspace, fixture, open, active, workspacePage } = setup(1);
    await open(1);
    const first = active();
    const cancel = vi.fn();
    const getForwardBundle = vi.fn(() => new Observable<never>(() => cancel));
    const messages = TestBed.inject(MsgService);
    Object.assign(messages, { getForwardBundle });
    workspacePage.set({ kind: 'forward', rootBundleId: 'root', bundleId: 'root', accessContext: { threadId: 1, seq: 12 } });
    fixture.detectChanges();
    expect(getForwardBundle).toHaveBeenCalledWith('root');
    workspace.activateTab(workspace.tabs()[0].tabId);
    expect(cancel).toHaveBeenCalledOnce();
    expect(active()).toBe(first);
    expect(workspace['panes'].size).toBe(1);
    fixture.destroy();
  });

  it('keeps nested forward snapshots isolated and restores their mounted tab synchronously', async () => {
    const { workspace, fixture, open, active, workspacePage } = setup(2);
    await open(1);
    const accessContext = { threadId: 1, seq: 12 };
    const row = { id: 1, sentAt: 1, profile: { displayName: 'A' }, contentType: 'PURE_TEXT', content: '{"text":"nested text"}' };
    workspacePage.set({ kind: 'forward', rootBundleId: 'root', bundleId: 'root', accessContext,
      closure: { id: 'root', accessContext, assets: [], messages: [{ ...row, contentType: 'FORWARD', childBundleId: 'child' }],
        children: [{ id: 'child', messages: [row, { ...row, id: 2, childBundleId: 'root' }] }] } });
    fixture.detectChanges();
    await vi.waitFor(() => expect(active()?.kind).toBe('forward'));
    const forward = active();
    const [chat, detail] = workspace.tabs();
    expect(detail.content).not.toHaveProperty('closure');
    const viewer = fixture.nativeElement.querySelector('app-forward-detail') as HTMLElement;
    viewer.querySelector('article button')!.dispatchEvent(new MouseEvent('click'));
    fixture.detectChanges();
    expect(viewer.textContent).toContain('nested text');
    expect(viewer.querySelector('article button:disabled')).not.toBeNull();
    workspace.activateTab(chat.tabId);
    expect(active()?.kind).toBe('chat');
    workspace.activateTab(detail.tabId);
    expect(active()).toBe(forward);
    expect(workspace.handleBack()).toBe(true);
    fixture.detectChanges();
    expect(viewer.textContent).not.toContain('nested text');
    expect(active()).toBe(forward);
    fixture.destroy();
  });

  it('evicts in tab order even when the first hidden tab was focused more recently', async () => {
    const { fixture, workspace, open, active } = setup(3);
    await open(1);
    const first = active();
    await open(2);
    const second = active();
    await open(3);
    const [a, b, c] = workspace.tabs();
    workspace.activateTab(a.tabId);
    workspace.activateTab(c.tabId);
    await open(4);
    expect(active()).toBe(first);
    expect(workspace.tabs().slice(0, 2)).toEqual([b, c]);
    workspace.activateTab(b.tabId);
    expect(active()).toBe(second);
    fixture.destroy();
  });

  it('reuses only the hidden pane, saves its draft and rejects stale ready callbacks', async () => {
    const { workspace, navigate, open, active, fixture } = setup(2);
    await open(1);
    const first = active() as ChatboxComponent;
    const pane = workspace['panes'].get(first)!;
    const composerId = pane.composer.composerId;
    const contextId = pane.composer.context()!.contextId;
    const save = vi.spyOn(TestBed.inject(ComposerDraftService), 'save').mockResolvedValue(true);
    vi.spyOn(pane.composer['editor']!, 'getSegments').mockReturnValue([{ kind: 'text', text: 'draft A' }]);
    await open(2);
    const second = active()!;
    expect(save).not.toHaveBeenCalled();
    const frames = vi.spyOn(first, 'prepareFrame').mockImplementation(() => {});
    navigate(3);
    expect(active()).toBeUndefined();
    expect(second.show()).toBe(true);
    expect(second.idle()).toBe(false);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ threadId: 1, text: 'draft A' }));
    navigate(4);
    expect(frames.mock.calls[0][0].aborted).toBe(true);
    frames.mock.calls[0][1]();
    expect(active()).toBeUndefined();
    frames.mock.calls[1][1]();
    expect(active()).toBe(first);
    expect(first.info()).toMatchObject({ threadId: 4 });
    expect(workspace.pool.full).toBe(true);
    expect(pane.composer.composerId).toBe(composerId);
    expect(pane.composer.context()!.contextId).not.toBe(contextId);
    expect(save).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('keeps all visible panes until commit and cancels a temporary host on synchronous switch', async () => {
    const { workspace, navigate, open, active, fixture } = setup(2);
    await open(1);
    await open(2);
    workspace.setTabMode(true);
    workspace.setColumns(2);
    const first = workspace.tabs()[0].tabId;
    const visible = [...workspace['tabHosts'].values()];
    const frames = vi.spyOn(ChatboxComponent.prototype, 'prepareFrame').mockImplementation(() => {});
    try {
      navigate(3);
      expect(workspace['panes'].size).toBe(3);
      expect(visible.every(host => host.show() && !host.idle())).toBe(true);
      workspace.activateTab(first);
      expect(frames.mock.calls[0][0].aborted).toBe(true);
      frames.mock.calls[0][1]();
      expect(active()).toBe(visible[0]);
      expect(workspace['panes'].size).toBe(2);
      navigate(4);
      frames.mock.calls[1][1]();
      expect(active()?.info()).toMatchObject({ threadId: 4 });
      expect(workspace['panes'].size).toBe(2);
      expect(workspace['visible'][0]).toBe(workspace.selectedTabId());
      expect(workspace.tabs()).toHaveLength(2);
    } finally {
      frames.mockRestore();
      fixture.destroy();
    }
  });

  it('restores the outgoing pane on a mid-close open and cancels preparation on back', async () => {
    const { workspace, navigate, open, active, fixture } = setup(5, 'compact');
    await open(1);
    await vi.waitFor(() => expect(workspace.animating()).toBe(false));
    const first = active()!;
    workspace.hide();
    fixture.detectChanges();
    expect(first.idle()).toBe(true);
    const panel = fixture.nativeElement.querySelector('.panel') as HTMLElement;
    const slide = panel.getAnimations()[0];
    if (slide) {
      slide.pause();
      slide.currentTime = 90;
    }
    navigate(2);
    expect(first.idle()).toBe(false);
    expect(first.show()).toBe(true);
    expect(workspace.target()).toBe('shown');
    const pending = workspace['pending']!;
    expect(workspace.handleBack()).toBe(true);
    fixture.detectChanges();
    expect(pending.controller.signal.aborted).toBe(true);
    await vi.waitFor(() => expect(workspace.animating()).toBe(false));
    expect(first.show()).toBe(false);
    expect(first.idle()).toBe(true);
    expect(workspace.tabs()).toHaveLength(1);
    expect(active()).toBeUndefined();
    fixture.destroy();
  });

  it('drops a stale open while waiting for a missing thread and allows focus to cancel the wait', async () => {
    const { workspace, open, navigate, active, fixture } = setup();
    await open(1);
    const first = active()!;
    navigate(2);
    const pending = workspace['pending']!;
    navigate(99);
    expect(pending.controller.signal.aborted).toBe(true);
    expect(workspace['panes'].size).toBe(1);
    expect(workspace['preparing']()).toBe(true);
    const pane = workspace['panes'].get(first)!;
    pane.element.dispatchEvent(new PointerEvent('pointerdown'));
    expect(active()).toBe(first);
    expect(workspace['preparing']()).toBe(false);
    expect(pane.composer.avoided()).toBe(false);
    fixture.destroy();
  });

  it('restores the active composer when hide and switch happen within one render turn', async () => {
    const { workspace, open, active, fixture } = setup();
    await open(1);
    const pane = workspace['panes'].get(active()!)!;
    const id = workspace.selectedTabId()!;
    workspace.hide();
    workspace.activateTab(id);
    await fixture.whenStable();
    expect(pane.composer.visible()).toBe(true);
    expect(active()?.idle()).toBe(false);
    fixture.destroy();
  });

  it('retains independent pane editors across focus, resize and leaving tab mode', async () => {
    const { fixture, workspace, open } = setup();
    for (const id of [1, 2, 3]) await open(id);
    workspace.setTabMode(true);
    workspace.setColumns(2);
    await fixture.whenStable();
    const panes = [...workspace['panes'].values()];
    const editors = panes.map(pane => pane.element.querySelector('app-chat-input'));
    await vi.waitFor(() => expect(panes.filter(pane => pane.composer.visible())).toHaveLength(2));
    const composerIds = panes.map(pane => pane.composer.composerId);
    expect(new Set(composerIds).size).toBe(3);
    const ids = panes.map(pane => pane.composer.context()?.contextId);
    const divider = fixture.nativeElement.querySelector('[role=separator]') as HTMLElement;
    const capture = vi.spyOn(divider, 'setPointerCapture').mockImplementation(() => {});
    const pointer = (type: string, clientX: number) => divider.dispatchEvent(
      new PointerEvent(type, { pointerId: 9, clientX, bubbles: true }),
    );
    pointer('pointerdown', 540);
    expect(capture).toHaveBeenCalledWith(9);
    expect(panes.some(pane => pane.composer.visible())).toBe(false);
    pointer('pointermove', 1000);
    pointer('pointerup', 1000);
    expect(panes[2].element.offsetWidth).toBe(720);
    expect(panes[0].element.offsetWidth).toBe(360);
    expect(panes.filter(pane => pane.composer.visible())).toHaveLength(2);
    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(panes[2].element.offsetWidth).toBe(696);
    expect(panes[0].element.offsetWidth).toBe(384);
    panes[0].element.dispatchEvent(new PointerEvent('pointerdown'));
    await fixture.whenStable();
    expect(workspace.selectedTabId()).toBe(workspace.tabs()[0].tabId);
    expect(panes.map(pane => pane.composer.context()?.contextId)).toEqual(ids);
    workspace.activateTab(workspace.tabs()[1].tabId);
    await fixture.whenStable();
    expect(workspace['visible']).toEqual([workspace.tabs()[2].tabId, workspace.tabs()[1].tabId]);
    expect(panes.map(pane => pane.composer.context()?.contextId)).toEqual(ids);
    expect(panes[1].element.offsetWidth).toBe(384);
    divider.dispatchEvent(new MouseEvent('dblclick'));
    expect(panes[1].element.offsetWidth).toBe(540);
    workspace.setColumns(1);
    workspace.setTabMode(false);
    await fixture.whenStable();
    expect(workspace.tabs()).toHaveLength(3);
    await vi.waitFor(() => expect(panes.filter(pane => pane.composer.visible())).toHaveLength(1));
    panes.forEach((pane, i) => expect(pane.element.querySelector('app-chat-input')).toBe(editors[i]));
    expect(panes.map(pane => pane.composer.composerId)).toEqual(composerIds);
    const adapter = panes[1].composer['adapter'];
    const detach = vi.spyOn(adapter, 'detach');
    const destroy = vi.spyOn(adapter, 'destroy');
    workspace.hide();
    expect(detach).toHaveBeenCalledOnce();
    expect(destroy).not.toHaveBeenCalled();
    fixture.destroy();
    expect(destroy).toHaveBeenCalledOnce();
    expect(detach).toHaveBeenCalledOnce();
  });
});
