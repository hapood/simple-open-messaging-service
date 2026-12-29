import { describe, expect, it, vi } from 'vitest';
import type { KeyboardObservation } from '../../services/keyboard-observation';
import { ChatboxKeyboardPadding } from './chatbox-keyboard-padding';
import { ChatboxPadding } from './chatbox-padding';
import { ChatboxPendingChanges } from './chatbox-pending-changes';

function observation(patch: Partial<KeyboardObservation>): KeyboardObservation {
  return {
    source: 'android-insets',
    bottomOcclusion: 0,
    targetBottomOcclusion: 0,
    estimatedVelocity: null,
    timestamp: 0,
    phase: 'animating',
    duration: null,
    animationId: null,
    viewport: { height: 800, offsetTop: 0, layoutHeight: 800 },
    rawWindowIme: null,
    ...patch,
  };
}

describe('composer height changes', () => {
  it('captures the latest absolute height and retains newer arrivals during rendering', () => {
    const pending = new ChatboxPendingChanges();
    const report = (heightPx: number) => pending.enqueue({ kind: 'composer-height', heightPx });
    report(64);
    report(88);
    pending.capture(new Set(['highlight'])).consume();
    const batch = pending.capture(new Set(['padding']));
    expect(batch.targetComposerHeight?.heightPx).toBe(88);
    expect(batch.structural).toBe(false);
    report(88);
    batch.consume();
    expect(pending.hasPending).toBe(true);
    expect(pending.targetComposerHeight).not.toBe(batch.targetComposerHeight);
    report(0);
    const dismissal = pending.capture(new Set(['padding']));
    expect(dismissal.targetComposerHeight?.heightPx).toBe(0);
    dismissal.consume();
    expect(pending.hasPending).toBe(false);
  });

  it('combines IME and composer only once after inactive and failed checks', () => {
    const padding = new ChatboxPadding();
    const keyboard = new ChatboxKeyboardPadding(change => padding.request(change));
    keyboard.observe(observation({ targetBottomOcclusion: 300 }));
    expect(padding.check(false, vi.fn(), 88)).toBe(false);
    expect(() => padding.check(true, () => { throw Error('failed'); }, 88)).toThrow();
    padding.check(true, vi.fn(), 88);
    expect(padding.current.bottom).toBe(388);
    expect(padding.check(true, vi.fn(), 0)).toBe(false);
    padding.check(true, vi.fn(), -88);
    expect(padding.current.bottom).toBe(300);
  });
});

describe('Chatbox layout ownership', () => {
  it('switches replacement current to eventual IME target without summing panels', () => {
    const request = vi.fn();
    const keyboard = new ChatboxKeyboardPadding(request);
    keyboard.observe(observation({ bottomOcclusion: 280, targetBottomOcclusion: 280, phase: 'settled' }));
    keyboard.observe(observation({ bottomOcclusion: 280, targetBottomOcclusion: 320, phase: 'animating' }));
    keyboard.observe(observation({ bottomOcclusion: 280, targetBottomOcclusion: 320, phase: 'animating' }));
    keyboard.observe(observation({ bottomOcclusion: 320, targetBottomOcclusion: 320, phase: 'settled' }));
    expect(request.mock.calls.map(([change]) => change.deltaPx)).toEqual([280, 40]);
  });
});

describe('Chatbox keyboard endpoint admission', () => {
  it('uses a prepare target immediately and ignores progress frames', () => {
    const request = vi.fn();
    const keyboard = new ChatboxKeyboardPadding(request);
    keyboard.observe(
      observation({ phase: 'animating', targetBottomOcclusion: 300 }),
    );
    for (const bottomOcclusion of [20, 80, 150, 300])
      keyboard.observe(
        observation({ bottomOcclusion, targetBottomOcclusion: 300 }),
      );
    keyboard.observe(observation({ bottomOcclusion: 200, targetBottomOcclusion: 300 }));
    keyboard.observe(observation({ targetBottomOcclusion: 300 }));
    expect(request.mock.calls).toEqual([[{ side: 'bottom', deltaPx: 300 }]]);
  });

  it('admits changed targets and ignores unchanged positions', () => {
    const request = vi.fn();
    const keyboard = new ChatboxKeyboardPadding(request);
    keyboard.observe(observation({ targetBottomOcclusion: 300 }));
    keyboard.observe(observation({ targetBottomOcclusion: 320 }));
    keyboard.observe(
      observation({ targetBottomOcclusion: 320 }),
    );
    keyboard.observe(
      observation({ targetBottomOcclusion: 0 }),
    );
    expect(request.mock.calls.map(([change]) => change.deltaPx)).toEqual([
      300, 20, -320,
    ]);
  });

  it('admits direct settled positions without prediction', () => {
    const request = vi.fn();
    const keyboard = new ChatboxKeyboardPadding(request);
    for (const position of [150, 150, 151])
      keyboard.observe(observation({ phase: 'settled', bottomOcclusion: position, targetBottomOcclusion: position }));
    expect(request.mock.calls.map(([change]) => change.deltaPx)).toEqual([150, 1]);
  });

  it('does not advance requested endpoint when submission fails', () => {
    const request = vi.fn().mockImplementationOnce(() => {
      throw new Error('rejected');
    });
    const keyboard = new ChatboxKeyboardPadding(request);
    expect(() =>
      keyboard.observe(observation({ targetBottomOcclusion: 300 })),
    ).toThrow('rejected');
    keyboard.observe(observation({ targetBottomOcclusion: 300 }));
    expect(request.mock.calls.map(([change]) => change.deltaPx)).toEqual([
      300, 300,
    ]);
  });
});

describe('Chatbox padding next-state consumption', () => {
  it('retains inactive changes and consumes once on activation', () => {
    const padding = new ChatboxPadding();
    const keyboard = new ChatboxKeyboardPadding((change) =>
      padding.request(change),
    );
    keyboard.observe(observation({ targetBottomOcclusion: 300 }));
    keyboard.observe(observation({ targetBottomOcclusion: 320 }));
    padding.request({ side: 'top', deltaPx: 40 });
    const apply = vi.fn();
    expect(padding.check(false, apply)).toBe(false);
    expect(padding.current).toEqual({ top: 0, bottom: 0 });
    expect(padding.hasPending).toBe(true);
    expect(padding.check(true, apply)).toBe(true);
    expect(padding.current).toEqual({ top: 40, bottom: 320 });
    expect(padding.check(true, apply)).toBe(false);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('retains reentrant additions and prevents recursive consumption', () => {
    const padding = new ChatboxPadding();
    padding.request({ side: 'bottom', deltaPx: 100 });
    padding.check(true, () => {
      padding.request({ side: 'bottom', deltaPx: -20 });
      expect(padding.check(true, vi.fn())).toBe(false);
    });
    expect(padding.current.bottom).toBe(100);
    expect(padding.hasPending).toBe(true);
    padding.check(true, () => {});
    expect(padding.current.bottom).toBe(80);
  });

  it('retains failed applications and validates against all queued deltas', () => {
    const padding = new ChatboxPadding();
    for (const deltaPx of [NaN, Infinity, 0.5, -1])
      expect(() => padding.request({ side: 'top', deltaPx })).toThrow();
    padding.request({ side: 'top', deltaPx: 100 });
    padding.request({ side: 'top', deltaPx: -100 });
    expect(() => padding.request({ side: 'top', deltaPx: -1 })).toThrow();
    expect(() =>
      padding.check(true, () => {
        throw new Error('render failed');
      }),
    ).toThrow('render failed');
    expect(padding.hasPending).toBe(true);
    expect(padding.current.top).toBe(0);
    padding.check(true, () => {});
    expect(padding.hasPending).toBe(false);
  });
});
