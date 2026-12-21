import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootstrapPlatform } from './platform.factory';
import { nativeTauriFixture } from './internal/native-ipc.test-helper';
import { UnsupportedCapabilityError } from './unsupported-capability-error';

describe('desktop notification settings capability', () => {
  const originalAgent = navigator.userAgent;
  const originalInternals = window.__TAURI_INTERNALS__;
  const originalTauri = window.__TAURI__;

  afterEach(() => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: originalAgent,
    });
    window.__TAURI_INTERNALS__ = originalInternals;
    window.__TAURI__ = originalTauri;
  });

  function host(kind: 'browser' | 'desktop' | 'android') {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: kind === 'android' ? 'Android' : 'Desktop',
    });
    if (kind === 'browser') delete window.__TAURI_INTERNALS__;
    else window.__TAURI_INTERNALS__ = {};
  }

  it.each(['browser', 'android'] as const)(
    'explicitly rejects %s without IPC or alternate permission prompting',
    async (kind) => {
      host(kind);
      const invoke = vi.fn();
      window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
      const settings = bootstrapPlatform().desktopNotifications;
      await expect(settings.permission()).rejects.toBeInstanceOf(
        UnsupportedCapabilityError,
      );
      await expect(settings.requestPermission()).rejects.toBeInstanceOf(
        UnsupportedCapabilityError,
      );
      await expect(settings.openSettings()).rejects.toBeInstanceOf(
        UnsupportedCapabilityError,
      );
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  it('routes all desktop settings operations and preserves native states', async () => {
    host('desktop');
    const invoke = vi
      .fn()
      .mockResolvedValueOnce('unsupported')
      .mockResolvedValueOnce('denied')
      .mockResolvedValueOnce(undefined);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    const settings = bootstrapPlatform().desktopNotifications;
    await expect(settings.permission()).resolves.toBe('unsupported');
    await expect(settings.requestPermission()).resolves.toBe('denied');
    await settings.openSettings();
    expect(invoke.mock.calls).toEqual([
      ['desktop_notification_permission', undefined],
      ['desktop_notification_request_permission', undefined],
      ['desktop_notification_open_settings', undefined],
    ]);
  });

  it('normalizes malformed permission responses without inventing authority', async () => {
    host('desktop');
    window.__TAURI__ = nativeTauriFixture({
      core: { invoke: vi.fn().mockResolvedValue({ authorized: true }) },
    });
    const settings = bootstrapPlatform().desktopNotifications;
    await expect(settings.permission()).resolves.toBe('unknown');
    await expect(settings.requestPermission()).resolves.toBe('unknown');
  });

  it('keeps the captured capability while subsequent reads select the new host', async () => {
    host('desktop');
    const platform = bootstrapPlatform();
    const settings = platform.desktopNotifications;
    host('browser');
    window.__TAURI__ = nativeTauriFixture({
      core: { invoke: vi.fn().mockResolvedValue('authorized') },
    });
    await expect(settings.permission()).resolves.toBe('authorized');
    await expect(
      platform.desktopNotifications.permission(),
    ).rejects.toBeInstanceOf(UnsupportedCapabilityError);
  });

  it('propagates missing desktop implementation rather than reporting unsupported', async () => {
    host('desktop');
    const error = new Error('command not found');
    window.__TAURI__ = nativeTauriFixture({ core: { invoke: vi.fn().mockRejectedValue(error) } });
    const settings = bootstrapPlatform().desktopNotifications;
    await expect(settings.permission()).rejects.toBe(error);
    await expect(settings.requestPermission()).rejects.toBe(error);
    await expect(settings.openSettings()).rejects.toBe(error);
  });
});
