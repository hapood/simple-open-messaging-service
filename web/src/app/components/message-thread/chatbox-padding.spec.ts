import { describe, expect, it, vi } from 'vitest';
import type { KeyboardObservation } from '../../services/keyboard-observation';
import { ChatboxKeyboardPadding } from './chatbox-keyboard-padding';
import { ChatboxPadding } from './chatbox-padding';
import { ChatboxComposerPadding } from './chatbox-composer-padding';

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

describe('measured composer padding', () => {
  it('submits initial occupation once, signed changes, and balanced detach', () => {
    const request = vi.fn();
    const producer = new ChatboxComposerPadding(request);
    producer.observeWeb(80);
    producer.observeWeb(80);
    producer.observeWeb(96);
    producer.observeWeb(72);
    producer.detach();
    producer.detach();
    producer.observeWeb(100);
    expect(request.mock.calls.map(([change]) => change.deltaPx)).toEqual([
      80, 16, -24, -72,
    ]);
  });

  it('buffers while inactive and repeated activation never adds initial height again', () => {
    const padding = new ChatboxPadding();
    const producer = new ChatboxComposerPadding((change) => padding.request(change));
    producer.observeWeb(80);
    padding.check(false, vi.fn());
    producer.observeWeb(90);
    expect(padding.current.bottom).toBe(0);
    const apply = vi.fn();
    padding.check(true, apply);
    padding.check(false, apply);
    padding.check(true, apply);
    expect(padding.current.bottom).toBe(90);
    expect(apply).toHaveBeenCalledTimes(1);
    producer.detach();
    padding.check(true, apply);
    expect(padding.current.bottom).toBe(0);
  });

  it('does not fabricate unknown native height or duplicate native IME geometry', () => {
    const padding = new ChatboxPadding();
    const producer = new ChatboxComposerPadding((change) => padding.request(change));
    const keyboard = new ChatboxKeyboardPadding((change) => padding.request(change));
    producer.observeNative(null, 0);
    expect(padding.hasPending).toBe(false);
    producer.observeNative(null, 24);
    producer.observeNative(64, 24);
    keyboard.observe(observation({ targetBottomOcclusion: 300 }));
    producer.observeNative(64, 24);
    keyboard.observe(observation({ targetBottomOcclusion: 300 }));
    padding.check(true, vi.fn());
    expect(padding.current.bottom).toBe(388);
    producer.observeNative(64, 16);
    padding.check(true, vi.fn());
    expect(padding.current.bottom).toBe(380);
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
