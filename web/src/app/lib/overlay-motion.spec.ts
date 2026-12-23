import { OverlayMotion, type OverlayFrameClock } from './overlay-motion';

function setup() {
  let now = 0;
  let next = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const clock: OverlayFrameClock = {
    now: () => now,
    request: (callback) => {
      pending.set(++next, callback);
      return next;
    },
    cancel: (handle) => pending.delete(handle),
  };
  function advance(ms: number) {
    now += ms;
    const frames = [...pending.values()];
    pending.clear();
    frames.forEach((frame) => frame(now));
  }
  const events: (string | number)[] = [];
  const motion = new OverlayMotion(
    (value) => events.push(value),
    () => events.push('freeze'),
    () => events.push('thaw'),
    clock,
  );
  return { motion, advance, pending, events };
}

describe('OverlayMotion', () => {
  it('paints and completes synchronously for snaps and settled targets', () => {
    const { motion, pending, events } = setup();
    motion.update(true, false, () => events.push('snap'));
    motion.update(true, true, () => events.push('already open'));
    expect(events).toEqual([1, 'snap', 1, 'already open']);
    expect(pending.size).toBe(0);
    expect(motion.animating()).toBe(false);
  });

  it('uses the opening and closing curves and settles after the final paint and thaw', () => {
    const { motion, advance, events } = setup();
    motion.update(true, true, () => events.push('opened'));
    expect(motion.animating()).toBe(true);
    advance(73.5);
    expect(events.at(-1)).toBeCloseTo(0.77, 4);
    advance(226.5);
    expect(events.slice(-3)).toEqual([1, 'thaw', 'opened']);
    expect(motion.animating()).toBe(false);
    motion.update(false, true, () => events.push('closed'));
    advance(130);
    expect(events.at(-1)).toBeCloseTo(0.5, 4);
    advance(70);
    expect(events.slice(-3)).toEqual([0, 'thaw', 'closed']);
  });

  it('reverses from the painted position without releasing reflow or accepting stale frames', () => {
    const { motion, advance, pending, events } = setup();
    motion.update(true, true, () => events.push('stale'));
    advance(73.5);
    const [stale] = pending.values();
    const progress = events.at(-1);
    motion.update(false, true, () => events.push('closed'));
    stale(500);
    expect(events).toEqual([0, 'freeze', progress]);
    advance(153);
    expect(motion.animating()).toBe(true);
    advance(2);
    expect(events.slice(-3)).toEqual([0, 'thaw', 'closed']);
    expect(pending.size).toBe(0);
  });

  it('replaces same-target completion without restarting the clock', () => {
    const { motion, advance, events } = setup();
    motion.update(true, true, () => events.push('stale'));
    advance(100);
    motion.update(true, true, () => events.push('latest'));
    advance(200);
    expect(events).not.toContain('stale');
    expect(events.slice(-3)).toEqual([1, 'thaw', 'latest']);
  });

  it('invalidates pending work on a snap or destruction, even before the first frame', () => {
    const { motion, pending, events } = setup();
    motion.update(true, true, () => events.push('stale'));
    const [opening] = pending.values();
    motion.update(true, false, () => events.push('snap'));
    opening(300);
    motion.update(false, true, () => events.push('stale'));
    const [closing] = pending.values();
    motion.destroy();
    motion.destroy();
    closing(500);
    motion.update(false, false, () => events.push('disposed'));
    expect(events).toEqual([0, 'freeze', 'thaw', 1, 'snap', 1, 'freeze', 'thaw']);
    expect(pending.size).toBe(0);
    expect(motion.animating()).toBe(false);
  });
});
