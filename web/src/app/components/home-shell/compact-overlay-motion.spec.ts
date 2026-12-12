import {
  CompactOverlayMotion,
  type OverlayFrameClock,
} from './compact-overlay-motion';

class FrameClock implements OverlayFrameClock {
  time = 0;
  next = 0;
  callbacks = new Map<number, FrameRequestCallback>();
  now = () => this.time;
  request = (callback: FrameRequestCallback) => {
    this.callbacks.set(++this.next, callback);
    return this.next;
  };
  cancel = (handle: number) => {
    this.callbacks.delete(handle);
  };
  advance(ms: number): void {
    this.time += ms;
    const callbacks = [...this.callbacks.values()];
    this.callbacks.clear();
    callbacks.forEach((callback) => callback(this.time));
  }
}

function setup() {
  const clock = new FrameClock();
  let progress = 0;
  let compact = true;
  let visible = false;
  let freezes = 0;
  const events: string[] = [];
  const motion = new CompactOverlayMotion(
    (value, mobile) => {
      progress = value;
      compact = mobile;
      events.push(`paint:${value}`);
    },
    (value) => {
      visible = value;
      events.push(`visible:${value}`);
    },
    () => {
      freezes++;
    },
    () => {
      freezes--;
    },
    clock,
  );
  return {
    motion,
    clock,
    events,
    state: () => ({ progress, compact, visible, freezes }),
  };
}

describe('compact overlay RAF motion', () => {
  it('snaps initial/layout state and never schedules desktop motion', () => {
    const { motion, clock, state } = setup();
    motion.update('expanded', false);
    motion.update('expanded', true);
    expect(state()).toEqual({
      progress: 1,
      compact: false,
      visible: false,
      freezes: 0,
    });
    motion.update('compact', true);
    expect(state()).toEqual({
      progress: 1,
      compact: true,
      visible: true,
      freezes: 0,
    });
    expect(clock.callbacks.size).toBe(0);
  });

  it('repaints late-mounted layout elements without restarting motion', () => {
    const { motion, clock, events, state } = setup();
    motion.update('expanded', true);
    motion.update('compact', true);
    events.length = 0;
    motion.update('compact', true);
    expect(events).toEqual(['paint:1']);
    motion.update('compact', false);
    clock.advance(50);
    const progress = state().progress;
    const frame = [...clock.callbacks.keys()][0];
    events.length = 0;
    motion.update('compact', false);
    expect(events).toEqual([`paint:${progress}`]);
    expect([...clock.callbacks.keys()]).toEqual([frame]);
    expect(state().freezes).toBe(1);
    motion.destroy();
  });

  it('retains presentation until the close endpoint is painted, not a timeout', () => {
    const { motion, clock, state, events } = setup();
    motion.update('compact', true);
    motion.update('compact', false);
    clock.advance(100);
    expect(state().progress).toBeGreaterThan(0);
    expect(state().visible).toBe(true);
    expect(state().freezes).toBe(1);
    clock.advance(100);
    expect(events.slice(-2)).toEqual(['paint:0', 'visible:false']);
    expect(state().freezes).toBe(0);
    expect(clock.callbacks.size).toBe(0);
  });

  it('reverses at the current painted position and rejects canceled frame callbacks', () => {
    const { motion, clock, state } = setup();
    motion.update('compact', false);
    motion.update('compact', true);
    clock.advance(60);
    const before = state().progress;
    const stale = [...clock.callbacks.values()][0];
    motion.update('compact', false);
    expect(state().progress).toBe(before);
    stale(300);
    expect(state().progress).toBe(before);
    expect(state().freezes).toBe(1);
    clock.advance(200);
    expect(state().progress).toBe(0);
    expect(state().freezes).toBe(0);
  });

  it('can retract before presenting a successor, but newer commands invalidate completion', () => {
    const { motion, clock, state } = setup();
    let completed = 0;
    motion.update('compact', false);
    motion.update('compact', true);
    clock.advance(60);
    motion.retractThen(() => {
      completed++;
    });
    clock.advance(200);
    expect(completed).toBe(1);
    expect(state().visible).toBe(false);
    motion.update('compact', true);
    clock.advance(60);
    motion.retractThen(() => {
      completed++;
    });
    motion.update('compact', true);
    clock.advance(300);
    expect(completed).toBe(1);
    expect(state().progress).toBe(1);
  });

  it('finishes a slide that started on compact, then rests for the new layout', () => {
    for (const open of [true, false]) {
      const { motion, clock, state } = setup();
      motion.update('compact', !open);
      motion.update('compact', open);
      clock.advance(60);
      const progress = state().progress;
      motion.update('medium', open);
      expect(state().progress).toBe(progress);
      expect(state().compact).toBe(true);
      expect(state().freezes).toBe(0);
      expect(clock.callbacks.size).toBe(1);
      clock.advance(400);
      expect(state()).toEqual({
        progress: open ? 1 : 0,
        compact: false,
        visible: false,
        freezes: 0,
      });
      expect(clock.callbacks.size).toBe(0);
    }
  });

  it('reduced motion and destroy cancel frames and balance reflow ownership', () => {
    const { motion, clock, state } = setup();
    motion.update('compact', false);
    motion.update('compact', true);
    motion.update('compact', true, true);
    expect(state().progress).toBe(1);
    expect(state().freezes).toBe(0);
    motion.update('compact', false);
    motion.destroy();
    motion.destroy();
    expect(state().freezes).toBe(0);
    expect(clock.callbacks.size).toBe(0);
    motion.update('compact', true);
    expect(clock.callbacks.size).toBe(0);
  });
});
