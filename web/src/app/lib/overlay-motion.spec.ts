import { OverlayMotion } from './overlay-motion';

const nextFrame = (): Promise<void> =>
  new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

function setup() {
  const el = document.createElement('div');
  el.style.width = '400px';
  el.style.height = '800px';
  document.body.append(el);
  const events: (string | number)[] = [];
  const motion = new OverlayMotion(
    {
      element: () => el,
      applyState: (state) => events.push(state),
    },
    () => events.push('freeze'),
    () => events.push('thaw'),
  );
  async function advance(ms: number) {
    for (const animation of el.getAnimations()) {
      const current =
        typeof animation.currentTime === 'number' ? animation.currentTime : 0;
      const timing = animation.effect?.getComputedTiming();
      const duration =
        typeof timing?.duration === 'number' ? timing.duration : 0;
      const next = current + ms;
      if (next >= duration) {
        animation.finish();
      } else {
        animation.pause();
        animation.currentTime = next;
      }
    }
    await nextFrame();
  }
  return {
    el,
    motion,
    advance,
    events,
    cleanup: () => {
      motion.destroy();
      el.remove();
    },
  };
}

describe('OverlayMotion', () => {
  it('applies resting transforms and completes synchronously for snaps and settled targets', () => {
    const { el, motion, events, cleanup } = setup();
    try {
      motion.update(true, false, () => events.push('snap'));
      expect(el.style.transform).toBe('none');
      motion.update(true, true, () => events.push('already open'));
      expect(events).toEqual([1, 'snap', 1, 'already open']);
      expect(el.getAnimations()).toHaveLength(0);
      expect(motion.animating()).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('runs compositor WAAPI curves and settles after thaw', async () => {
    const { el, motion, advance, events, cleanup } = setup();
    try {
      motion.update(true, true, () => events.push('opened'));
      expect(motion.animating()).toBe(true);
      expect(el.getAnimations()).toHaveLength(1);
      await advance(73.5);
      const midTx = getComputedStyle(el).transform;
      expect(midTx).not.toBe('none');
      await advance(226.5);
      expect(el.style.transform).toBe('none');
      expect(events.slice(-3)).toEqual(['thaw', 1, 'opened']);
      expect(motion.animating()).toBe(false);

      motion.update(false, true, () => events.push('closed'));
      expect(el.getAnimations()).toHaveLength(1);
      // Fast initial departure: >75% of exit travel completes in the first 75ms.
      await advance(75);
      expect(motion.animating()).toBe(true);
      const exitMidMatrix = getComputedStyle(el).transform;
      expect(exitMidMatrix).not.toBe('none');
      await advance(125);
      expect(motion.animating()).toBe(true);
      await advance(50);
      expect(el.style.transform).toContain('100%');
      expect(events.slice(-3)).toEqual(['thaw', 0, 'closed']);
    } finally {
      cleanup();
    }
  });

  it('reverses from the rendered mid-flight position without releasing reflow or accepting stale completions', async () => {
    const { el, motion, advance, events, cleanup } = setup();
    try {
      motion.update(true, true, () => events.push('stale'));
      const [opening] = el.getAnimations();
      await advance(73.5);
      motion.update(false, true, () => events.push('closed'));
      expect(opening.playState).toBe('idle');
      expect(events).toEqual(['freeze', 'moving', 'moving']);
      const [closing] = el.getAnimations();
      const keyframes =
        closing.effect instanceof KeyframeEffect
          ? closing.effect.getKeyframes()
          : [];
      // Reversed from ~77% progress (~23% translate3d), not 0% or 100%.
      expect(String(keyframes[0]?.['transform'])).not.toContain(
        'translate3d(0%',
      );
      expect(String(keyframes[0]?.['transform'])).not.toContain(
        'translate3d(100%',
      );
      await advance(190);
      expect(motion.animating()).toBe(true);
      await advance(5);
      expect(events.slice(-3)).toEqual(['thaw', 0, 'closed']);
      expect(el.getAnimations()).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  it('replaces same-target completion without restarting the active animation', async () => {
    const { el, motion, advance, events, cleanup } = setup();
    try {
      motion.update(true, true, () => events.push('stale'));
      const [initial] = el.getAnimations();
      await advance(100);
      motion.update(true, true, () => events.push('latest'));
      expect(el.getAnimations()[0]).toBe(initial);
      await advance(200);
      expect(events).not.toContain('stale');
      expect(events.slice(-3)).toEqual(['thaw', 1, 'latest']);
    } finally {
      cleanup();
    }
  });

  it('invalidates pending animations on a snap or destruction', () => {
    const { el, motion, events, cleanup } = setup();
    try {
      motion.update(true, true, () => events.push('stale'));
      const [opening] = el.getAnimations();
      motion.update(true, false, () => events.push('snap'));
      expect(opening.playState).toBe('idle');
      motion.update(false, true, () => events.push('stale'));
      const [closing] = el.getAnimations();
      motion.destroy();
      motion.destroy();
      expect(closing.playState).toBe('idle');
      motion.update(false, false, () => events.push('disposed'));
      expect(events).toEqual([
        'freeze',
        'moving',
        'thaw',
        1,
        'snap',
        'freeze',
        'moving',
        'thaw',
      ]);
      expect(el.getAnimations()).toHaveLength(0);
      expect(motion.animating()).toBe(false);
    } finally {
      cleanup();
    }
  });
});
