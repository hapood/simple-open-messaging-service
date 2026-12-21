import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './internal/native-ipc.test-helper';
import { PLATFORM } from '../platform-bridge';
import { UnsupportedCapabilityError } from './unsupported-capability-error';

describe('native domain capabilities', () => {
  const originalInternals = window.__TAURI_INTERNALS__;
  const originalTauri = window.__TAURI__;
  const invoke = vi.fn();
  afterEach(() => {
    window.__TAURI_INTERNALS__ = originalInternals;
    window.__TAURI__ = originalTauri;
    TestBed.resetTestingModule();
  });

  it('uses the captured injected live selector without exposing command IPC', async () => {
    delete window.__TAURI_INTERNALS__;
    const platform = TestBed.inject(PLATFORM);
    expect(() => platform.nativeSession.beginLogin()).toThrow(
      UnsupportedCapabilityError,
    );
    expect(() => platform.nativeRecentTargets.read('login')).toThrow(
      UnsupportedCapabilityError,
    );
    expect(() => platform.notificationHost.homeReady('login')).toThrow(
      UnsupportedCapabilityError,
    );
    window.__TAURI_INTERNALS__ = {};
    invoke.mockResolvedValue('new-login');
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    await expect(platform.nativeSession.beginLogin()).resolves.toBe(
      'new-login',
    );
    await platform.nativeRecentTargets.remember('login', [42]);
    expect(invoke).toHaveBeenLastCalledWith('forward_recent_targets_remember', {
      expectedSessionUuid: 'login',
      threadIds: [42],
    });
    await platform.notificationHost.consumeClick('login', 'notice');
    expect(invoke).toHaveBeenLastCalledWith('notification_click_consumed', {
      loginSessionId: 'login',
      notificationId: 'notice',
    });
  });
});
