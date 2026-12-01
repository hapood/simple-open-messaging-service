import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  finishNativeLaunch,
  hasNativeLaunch,
  setLaunchStage,
  setLaunchTheme,
  waitForLaunchPaint,
} from './native-launch';

const originalTauri = window.__TAURI__;
const originalTauriInternals = window.__TAURI_INTERNALS__;
const originalShell = window.SomsShell;
const originalGeneration = window.__SOMS_LAUNCH_GENERATION__;
const originalUa = navigator.userAgent;

afterEach(() => {
  window.__TAURI__ = originalTauri;
  window.__TAURI_INTERNALS__ = originalTauriInternals;
  window.SomsShell = originalShell;
  window.__SOMS_LAUNCH_GENERATION__ = originalGeneration;
  Object.defineProperty(navigator, 'userAgent', {
    value: originalUa,
    configurable: true,
  });
  vi.restoreAllMocks();
});

describe('native launch renderer facts', () => {
  it('does not invoke desktop IPC without a native launch owner', async () => {
    delete window.__SOMS_LAUNCH_GENERATION__;
    delete window.SomsShell;
    const invoke = vi.fn();
    window.__TAURI__ = { core: { invoke } };
    expect(hasNativeLaunch()).toBe(false);
    await setLaunchTheme('dark');
    setLaunchStage('session');
    await finishNativeLaunch();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('includes the native launch generation in each desktop report', async () => {
    window.__SOMS_LAUNCH_GENERATION__ = 'launch-1';
    window.__TAURI_INTERNALS__ = {};
    const invoke = vi.fn().mockResolvedValue(undefined);
    window.__TAURI__ = { core: { invoke } };
    expect(hasNativeLaunch()).toBe(true);
    await setLaunchTheme('dark');
    setLaunchStage('interface');
    await finishNativeLaunch();
    expect(invoke.mock.calls).toEqual([
      [
        'launch_update',
        { generation: 'launch-1', update: { kind: 'theme', mode: 'dark' } },
      ],
      [
        'launch_update',
        {
          generation: 'launch-1',
          update: { kind: 'stage', stage: 'interface' },
        },
      ],
      ['launch_update', { generation: 'launch-1', update: { kind: 'ready' } }],
    ]);
  });

  it('reports Android facts without a fabricated desktop launch identity', async () => {
    delete window.__SOMS_LAUNCH_GENERATION__;
    const invoke = vi.fn().mockResolvedValue(undefined);
    window.__TAURI__ = { core: { invoke } };
    window.__TAURI_INTERNALS__ = {};
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Linux; Android 14)',
      configurable: true,
    });
    expect(hasNativeLaunch()).toBe(true);
    await setLaunchTheme('system');
    setLaunchStage('config');
    await finishNativeLaunch();
    expect(invoke.mock.calls).toEqual([
      [
        'launch_update',
        { update: { kind: 'theme', mode: 'system' } },
      ],
      [
        'launch_update',
        { update: { kind: 'stage', stage: 'config' } },
      ],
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
