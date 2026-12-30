import { OverlayMotion, OVERLAY_OPEN_DURATION_MS, OVERLAY_CLOSE_DURATION_MS } from './overlay-motion';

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

  it('holds a closing slide while preparing a replacement and rejects the old completion', async () => {
    const { el, motion, advance, events, cleanup } = setup();
    try {
      motion.update(true, false);
      motion.update(false, true, () => events.push('stale'));
      await advance(80);
      motion.interrupt();
      expect(motion.animating()).toBe(false);
      const held = el.style.transform;
      expect(held).not.toBe('none');
      await nextFrame();
      expect(el.style.transform).toBe(held);
      motion.update(true, true, () => events.push('opened'));
      await advance(OVERLAY_OPEN_DURATION_MS);
      expect(events).not.toContain('stale');
      expect(events.at(-1)).toBe('opened');
    } finally {
      cleanup();
    }
  });

  it('runs compositor WAAPI curves and publishes the resting state before completion', async () => {
    const { el, motion, advance, events, cleanup } = setup();
    try {
      motion.update(true, true, () => events.push('opened'));
      expect(motion.animating()).toBe(true);
      expect(el.getAnimations()).toHaveLength(1);
      await advance(73.5);
      const midTx = getComputedStyle(el).transform;
      expect(midTx).not.toBe('none');
      await advance(OVERLAY_OPEN_DURATION_MS - 73.5);
      expect(el.style.transform).toBe('none');
      expect(events.slice(-2)).toEqual([1, 'opened']);
      expect(motion.animating()).toBe(false);

      motion.update(false, true, () => events.push('closed'));
      expect(el.getAnimations()).toHaveLength(1);
      await advance(75);
      expect(motion.animating()).toBe(true);
      const exitMidMatrix = getComputedStyle(el).transform;
      expect(exitMidMatrix).not.toBe('none');
      await advance(125);
      expect(motion.animating()).toBe(true);
      await advance(OVERLAY_CLOSE_DURATION_MS - 200);
      expect(el.style.transform).toContain('100%');
      expect(events.slice(-2)).toEqual([0, 'closed']);
    } finally {
      cleanup();
    }
  });

  it('reverses from the rendered mid-flight position without accepting stale completions', async () => {
    const { el, motion, advance, events, cleanup } = setup();
    try {
      motion.update(true, true, () => events.push('stale'));
      const [opening] = el.getAnimations();
      await advance(73.5);
      motion.update(false, true, () => events.push('closed'));
      expect(opening.playState).toBe('idle');
      expect(events).toEqual(['moving', 'moving']);
      const [closing] = el.getAnimations();
      const keyframes =
        closing.effect instanceof KeyframeEffect
          ? closing.effect.getKeyframes()
          : [];
      // Reverse from the rendered position, not either endpoint.
      expect(String(keyframes[0]?.['transform'])).not.toContain(
        'translate3d(0%',
      );
      expect(String(keyframes[0]?.['transform'])).not.toContain(
        'translate3d(100%',
      );
      const duration = Number(closing.effect!.getComputedTiming().duration);
      expect(duration).toBeLessThan(OVERLAY_CLOSE_DURATION_MS);
      await advance(duration / 2);
      expect(motion.animating()).toBe(true);
      await advance(duration);
      expect(events.slice(-2)).toEqual([0, 'closed']);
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
      await advance(OVERLAY_OPEN_DURATION_MS - 100);
      expect(events).not.toContain('stale');
      expect(events.slice(-2)).toEqual([1, 'latest']);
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
        'moving',
        1,
        'snap',
        'moving',
      ]);
      expect(el.getAnimations()).toHaveLength(0);
      expect(motion.animating()).toBe(false);
    } finally {
      cleanup();
    }
  });
});
