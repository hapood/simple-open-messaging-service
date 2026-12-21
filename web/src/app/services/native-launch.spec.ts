import { describe, it, expect, vi, afterEach } from 'vitest';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import {
  notifyNativeLaunchReady,
  setLaunchTheme,
  waitForLaunchPaint,
} from './native-launch';

import { bootstrapPlatform } from './platform/platform.factory';
import type { PlatformLaunch } from './platform-bridge';

const originalTauri = window.__TAURI__;
const originalTauriInternals = window.__TAURI_INTERNALS__;
const originalShell = window.SomsShell;
const originalUa = navigator.userAgent;

afterEach(() => {
  window.__TAURI__ = originalTauri;
  window.__TAURI_INTERNALS__ = originalTauriInternals;
  window.SomsShell = originalShell;
  Object.defineProperty(navigator, 'userAgent', {
    value: originalUa,
    configurable: true,
  });
  vi.restoreAllMocks();
});

describe('native launch renderer facts', () => {
  it('does not invoke native IPC in the browser', async () => {
    delete window.__TAURI_INTERNALS__;
    delete window.SomsShell;
    const invoke = vi.fn();
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    await setLaunchTheme(bootstrapPlatform().launch, 'dark');
    await notifyNativeLaunchReady(bootstrapPlatform().launch);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['Windows NT 10.0', 'Macintosh', 'X11; Linux x86_64'])(
    'uses the same initialization contract on %s',
    async (userAgent) => {
      Object.defineProperty(navigator, 'userAgent', {
        value: userAgent,
        configurable: true,
      });
      window.__TAURI_INTERNALS__ = {};
      const invoke = vi.fn().mockResolvedValue(undefined);
      window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
      await setLaunchTheme(bootstrapPlatform().launch, 'dark');
      await notifyNativeLaunchReady(bootstrapPlatform().launch);
      expect(invoke.mock.calls).toEqual([
        ['launch_update', { update: { kind: 'theme', mode: 'dark' } }],
        ['launch_update', { update: { kind: 'ready' } }],
      ]);
    },
  );

  it('uses the same initialization contract on Android', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    window.__TAURI_INTERNALS__ = {};
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Linux; Android 14)',
      configurable: true,
    });
    await setLaunchTheme(bootstrapPlatform().launch, 'system');
    await notifyNativeLaunchReady(bootstrapPlatform().launch);
    expect(invoke.mock.calls).toEqual([
      ['launch_update', { update: { kind: 'theme', mode: 'system' } }],
      ['launch_update', { update: { kind: 'ready' } }],
    ]);
  });

  it('reports through the explicit capability without selecting a host', async () => {
    const report = vi.fn<PlatformLaunch['report']>().mockResolvedValue();
    const launch: PlatformLaunch = { report };
    await setLaunchTheme(launch, 'light');
    await notifyNativeLaunchReady(launch);
    expect(report.mock.calls).toEqual([
      [{ kind: 'theme', mode: 'light' }],
      [{ kind: 'ready' }],
    ]);
  });

  it('retains a captured browser capability after the live host changes', async () => {
    delete window.__TAURI_INTERNALS__;
    delete window.SomsShell;
    const launch = bootstrapPlatform().launch;
    window.__TAURI_INTERNALS__ = {};
    const invoke = vi.fn().mockResolvedValue(undefined);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    await notifyNativeLaunchReady(launch);
    expect(invoke).not.toHaveBeenCalled();
    await notifyNativeLaunchReady(bootstrapPlatform().launch);
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('exposes native adapter failures but keeps startup reports best-effort', async () => {
    window.__TAURI_INTERNALS__ = {};
    const error = new Error('native unavailable');
    const invoke = vi.fn().mockRejectedValue(error);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    const launch = bootstrapPlatform().launch;
    await expect(launch.report({ kind: 'ready' })).rejects.toBe(error);
    await expect(setLaunchTheme(launch, 'dark')).resolves.toBeUndefined();
    await expect(notifyNativeLaunchReady(launch)).resolves.toBeUndefined();
  });

  it('keeps synchronous adapter failures within the existing startup policy', async () => {
    const launch: PlatformLaunch = {
      report() {
        throw new Error('missing adapter');
      },
    };
    await expect(setLaunchTheme(launch, 'dark')).resolves.toBeUndefined();
    await expect(notifyNativeLaunchReady(launch)).resolves.toBeUndefined();
  });

  it('does not equate stability or the first animation frame with painted readiness', async () => {
    let stabilize!: () => void;
    const stable = new Promise<void>((resolve) => {
      stabilize = resolve;
    });
    const frames: FrameRequestCallback[] = [];
    const frame = vi.fn((callback: FrameRequestCallback) =>
      frames.push(callback),
    );
    const ready = vi.fn();
    const painted = waitForLaunchPaint(() => stable, frame).then(ready);
    expect(frame).not.toHaveBeenCalled();
    stabilize();
    await Promise.resolve();
    expect(frame).toHaveBeenCalledTimes(1);
    expect(ready).not.toHaveBeenCalled();
    frames.shift()!(0);
    expect(ready).not.toHaveBeenCalled();
    frames.shift()!(16);
    await painted;
    expect(ready).toHaveBeenCalledOnce();
  });
});
