import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  notifyNativeLaunchReady,
  setLaunchTheme,
  waitForLaunchPaint,
} from './native-launch';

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
    window.__TAURI__ = { core: { invoke } };
    await setLaunchTheme('dark');
    await notifyNativeLaunchReady();
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['Windows NT 10.0', 'Macintosh', 'X11; Linux x86_64'])(
    'uses the same initialization contract on %s', async (userAgent) => {
    Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
    window.__TAURI_INTERNALS__ = {};
    const invoke = vi.fn().mockResolvedValue(undefined);
    window.__TAURI__ = { core: { invoke } };
    await setLaunchTheme('dark');
    await notifyNativeLaunchReady();
    expect(invoke.mock.calls).toEqual([
      ['launch_update', { update: { kind: 'theme', mode: 'dark' } }],
      ['launch_update', { update: { kind: 'ready' } }],
    ]);
  });

  it('uses the same initialization contract on Android', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    window.__TAURI__ = { core: { invoke } };
    window.__TAURI_INTERNALS__ = {};
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Linux; Android 14)',
      configurable: true,
    });
    await setLaunchTheme('system');
    await notifyNativeLaunchReady();
    expect(invoke.mock.calls).toEqual([
      ['launch_update', { update: { kind: 'theme', mode: 'system' } }],
      ['launch_update', { update: { kind: 'ready' } }],
    ]);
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
