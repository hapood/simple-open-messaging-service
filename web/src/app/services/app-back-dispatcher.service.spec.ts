import { TestBed } from '@angular/core/testing';
import { AppBackDispatcherService } from './app-back-dispatcher.service';
import { HomeLifetime } from './home-lifetime.service';
import { NavigationDepth } from './navigation-depth.service';
import { PLATFORM } from './platform-bridge';

describe('AppBackDispatcherService', () => {
  let service: AppBackDispatcherService;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      { provide: HomeLifetime, useValue: { isReady: () => true } },
      { provide: NavigationDepth, useValue: { install: vi.fn() } },
      { provide: PLATFORM, useValue: { rootBack: vi.fn() } },
    ] });
    service = TestBed.inject(AppBackDispatcherService);
  });
  afterEach(() => { window.__SOMS_BACK__ = undefined; });

  it('dispatches global, workspace, temporary handlers, then platform fallback', () => {
    const calls: string[] = [];
    const unregisterPage = service.registerPageDialogs(() => { calls.push('global'); return true; });
    const unregister = service.registerWorkspace(() => { calls.push('workspace'); return true; });
    service.register(() => { calls.push('temporary'); return false; });
    service.setFallback(() => { calls.push('fallback'); return true; });
    expect(service.handleBack()).toBe(true);
    expect(calls).toEqual(['global']);
    unregisterPage();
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
