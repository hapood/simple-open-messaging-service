import { describe, expect, it } from 'vitest';
import { WorkspacePool, type WorkspaceTabContent } from './workspace-pool';
import { workspacePageKey } from './workspace-page';

const chat = (threadId: number): WorkspaceTabContent => ({ page: { kind: 'chat', threadId }, state: {} });
const forward = (seq: number): WorkspaceTabContent => ({
  page: { kind: 'forward', bundleId: 'bundle', rootBundleId: 'root', accessContext: { threadId: 1, seq } }, state: {},
});

describe('typed workspace pool', () => {
  it('separates tab identity from order and reuse keys, with unique search tabs', () => {
    const pool = new WorkspacePool();
    const source = pool.open(chat(1));
    const target = pool.open(forward(1));
    expect(pool.tabMode).toBe(true);
    expect(pool.open(forward(2))).toBe(target);
    expect(pool.tabs).toHaveLength(2);
    pool.reorder([target, source]);
    expect(pool.tabs.map(tab => tab.tabId)).toEqual([target, source]);
    const search: WorkspaceTabContent = { page: { kind: 'advanced-search', scope: { kind: 'threads', threadIds: [1] } }, state: { query: '' } };
    expect(pool.open(search)).not.toBe(pool.open(search));
  });

  it('keys forwarded records by bundle only', () => {
    expect(workspacePageKey(forward(1).page as Parameters<typeof workspacePageKey>[0]))
      .toBe(workspacePageKey(forward(2).page as Parameters<typeof workspacePageKey>[0]));
  });

  it('grants business permission only when ready and shown; reverses using object identity', () => {
    const pool = new WorkspacePool();
    pool.setTabMode(true);
    const id = pool.open(chat(1));
    const panel = pool.panels[0];
    const enter = pool.pendingMotion!;
    pool.markReady(panel);
    expect(panel.state).toBe('idle');
    pool.finishMotion(enter);
    expect(panel.state).toBe('active');
    const leave = pool.hide()!;
    expect(panel.state).toBe('idle');
    pool.activateTab(id);
    pool.finishMotion(leave);
    expect(pool.wrapperState).toBe('opening');
    pool.finishMotion(pool.pendingMotion!);
    expect(panel.state).toBe('active');
    expect(pool.panels[0]).toBe(panel);
  });

  it('never resurrects preDestroy and rejects stale readiness and state writes', () => {
    const pool = new WorkspacePool();
    const id = pool.open(chat(1));
    const old = pool.panels[0];
    const update = pool.bindUpdateTabState(old);
    pool.finishMotion(pool.pendingMotion!);
    pool.hide();
    expect(old.state).toBe('preDestroy');
    pool.activateTab(id);
    const fresh = pool.panels.find(panel => panel !== old)!;
    pool.markReady(old);
    update({ page: { kind: 'chat', threadId: 1 }, state: { draft: 'stale' } });
    expect(pool.tabs[0].content.state).toEqual({});
    expect(old.state).toBe('preDestroy');
    pool.markReady(fresh);
    pool.finishMotion(pool.pendingMotion!);
    expect(fresh.state).toBe('active');
    pool.destroyPanel(old);
    expect(old.state).toBe('destroyed');
  });

  it('preserves full state through eviction and bounds live panels', () => {
    const pool = new WorkspacePool(1);
    pool.setTabMode(true);
    const first = pool.open(chat(1));
    const old = pool.panels[0];
    pool.bindUpdateTabState(old)({ page: { kind: 'chat', threadId: 99 }, state: { draft: 'saved', scroll: { anchorId: '42', offset: 8 } } });
    pool.open(chat(2));
    expect(old.state).toBe('preDestroy');
    pool.activateTab(first);
    expect(pool.tabs[0].content).toEqual({ page: { kind: 'chat', threadId: 1 }, state: { draft: 'saved', scroll: { anchorId: '42', offset: 8 } } });
    expect(pool.panels.filter(panel => panel.state !== 'preDestroy')).toHaveLength(1);
  });

  it('closes right then left, and disabling mode keeps the selected instance', () => {
    const pool = new WorkspacePool();
    pool.setTabMode(true);
    const left = pool.open(chat(1));
    const middle = pool.open(chat(2));
    const right = pool.open(chat(3));
    pool.activateTab(middle);
    pool.closeTab(middle);
    expect(pool.selectedTabId).toBe(right);
    pool.closeTab(right);
    expect(pool.selectedTabId).toBe(left);
    pool.open(chat(4));
    pool.activateTab(left);
    const selected = pool.panels.find(panel => panel.tabId === left);
    pool.finishMotion(pool.pendingMotion!);
    pool.setTabMode(false);
    expect(pool.tabs.map(tab => tab.tabId)).toEqual([left]);
    expect(pool.panels.find(panel => panel.tabId === left)).toBe(selected);
    expect(pool.wrapperState).toBe('shown');
  });

  it('preserves tab-mode pool on hide, but destroys non-tab pages after motion', () => {
    const pool = new WorkspacePool();
    pool.open(chat(1));
    pool.finishMotion(pool.pendingMotion!);
    pool.setTabMode(true);
    const panel = pool.panels[0];
    pool.finishMotion(pool.hide()!);
    expect(pool.panels[0]).toBe(panel);
    expect(pool.tabMode).toBe(true);
    pool.activateTab(pool.selectedTabId!);
    pool.finishMotion(pool.pendingMotion!);
    pool.setTabMode(false);
    pool.finishMotion(pool.hide()!);
    expect(panel.state).toBe('destroyed');
    expect(pool.panels).toEqual([]);
    pool.reset();
    expect(pool.tabs).toEqual([]);
    expect(pool.tabMode).toBe(false);
  });
});
