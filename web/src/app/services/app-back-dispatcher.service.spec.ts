import { TestBed } from '@angular/core/testing';
import { AppBackDispatcherService } from './app-back-dispatcher.service';
import { GlobalDialogController } from './dialog-controller';

describe('AppBackDispatcherService', () => {
  let service: AppBackDispatcherService;
  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(AppBackDispatcherService);
  });
  afterEach(() => { window.__SOMS_BACK__ = undefined; });

  it('dispatches global, workspace, temporary handlers, then platform fallback', () => {
    const calls: string[] = [];
    const global = TestBed.inject(GlobalDialogController);
    const id = global.openEntry({ kind: 'dialog' });
    global.ref(id).register({ requestBack: () => { calls.push('global'); } });
    const unregister = service.registerWorkspace(() => { calls.push('workspace'); return true; });
    service.register(() => { calls.push('temporary'); return false; });
    service.setFallback(() => { calls.push('fallback'); return true; });
    expect(service.handleBack()).toBe(true);
    expect(calls).toEqual(['global']);
    global.close(id);
    expect(service.handleBack()).toBe(true);
    unregister();
    expect(service.handleBack()).toBe(true);
    expect(calls).toEqual(['global', 'workspace', 'temporary', 'fallback']);
  });

  it('ignores stale workspace unregister callbacks and never revives destroyed owners', () => {
    const first = vi.fn(() => true);
    const second = vi.fn(() => true);
    const unregisterFirst = service.registerWorkspace(first);
    const unregisterSecond = service.registerWorkspace(second);
    unregisterFirst();
    expect(service.handleBack()).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    unregisterSecond();
    unregisterFirst();
    expect(service.handleBack()).toBe(false);
  });

  it('uses LIFO boolean consumption and safely unregisters non-top handlers', () => {
    const first = vi.fn(() => true);
    const second = vi.fn(() => false);
    const unregister = service.register(first);
    service.register(second);
    expect(service.handleBack()).toBe(true);
    unregister();
    expect(service.handleBack()).toBe(false);
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledTimes(2);
  });
});
