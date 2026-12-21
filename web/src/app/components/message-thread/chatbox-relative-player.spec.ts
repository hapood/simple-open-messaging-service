import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatboxRelativePlayer } from './chatbox-relative-player';
let now: number;
let frames: Map<number, FrameRequestCallback>;
let id: number;
beforeEach(() => {
  now = id = 0;
  frames = new Map();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(++id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function frame(elapsed = 16) {
  now += elapsed;
  const callbacks = [...frames.values()];
  frames.clear();
  callbacks.forEach((cb) => cb(now));
}
function fixture(position = 500) {
  const geometry = { position, maximum: 2000 };
  const write = vi.fn((value: number) => {
    geometry.position = value;
  });
  const settled = vi.fn();
  const read = vi.fn(() => geometry);
  const player = new ChatboxRelativePlayer({
    read,
    write,
    settled,
    reducedMotion: () => false,
  });
  return { geometry, player, read, write, settled };
}
it.each([300, -300])(
  'integrates signed travel %s to its exact endpoint',
  (distance) => {
    const { player, geometry } = fixture();
    const done = vi.fn();
    player.travel(distance, done);
    frame();
    expect(Math.sign(player.velocity)).toBe(Math.sign(distance));
    for (let i = 0; i < 1000 && player.running; i++) frame();
    expect(geometry.position).toBeCloseTo(500 + distance);
    expect(done.mock.calls).toEqual([[{ status: 'completed' }]]);
  },
);
it('compensation changes geometry only and finish snaps remaining travel', () => {
  const { player, geometry } = fixture();
  player.travel(400, vi.fn());
  frame();
  const velocity = player.velocity;
  const remaining = player.remaining;
  geometry.position += 200;
  expect(player.velocity).toBe(velocity);
  expect(player.remaining).toBe(remaining);
  player.finishAnimation();
  expect(geometry.position).toBeCloseTo(1100);
  expect(frames.size).toBe(0);
});
it('rechecks recovery before applying a stale frame', () => {
  const { player, geometry, write, settled } = fixture(-100);
  player.recover();
  frame();
  write.mockClear();
  geometry.position = 20;
  frame();
  expect(write).not.toHaveBeenCalled();
  expect(geometry.position).toBe(20);
  expect(player.running).toBe(false);
  expect(settled).toHaveBeenCalledTimes(1);
});
it('brakes through reversal with independently signed velocity and travel', () => {
  const { player, geometry } = fixture();
  const done = vi.fn();
  player.travel(900, done);
  for (let i = 0; i < 8; i++) frame();
  player.travel(-200, vi.fn());
  expect(player.velocity).toBeGreaterThan(0);
  expect(player.remaining).toBe(-200);
  expect(done.mock.calls).toEqual([[{ status: 'cancelled' }]]);
  const start = geometry.position;
  frame();
  expect(geometry.position).toBeGreaterThan(start);
  expect(player.remaining).toBeLessThan(-200);
  expect(player.remaining).toBeCloseTo(-200 - (geometry.position - start));
  for (let i = 0; i < 1000 && player.running; i++) frame();
  expect(geometry.position).toBeCloseTo(start - 200);
});
it.each([250, -250])(
  'relays same-direction travel %s from current position',
  (distance) => {
    const { player, geometry } = fixture(1000);
    const old = vi.fn();
    const next = vi.fn();
    player.travel(distance * 2, old);
    for (let i = 0; i < 5; i++) frame();
    const start = geometry.position;
    const velocity = player.velocity;
    player.travel(distance, next);
    expect(player.velocity).toBe(velocity);
    expect(player.remaining).toBe(distance);
    expect(old.mock.calls).toEqual([[{ status: 'cancelled' }]]);
    for (let i = 0; i < 1000 && player.running; i++) frame();
    expect(geometry.position).toBeCloseTo(start + distance);
    expect(next.mock.calls).toEqual([[{ status: 'completed' }]]);
  },
);
it('cancellation releases ownership exactly once before reentrant completion', () => {
  const { player } = fixture();
  const successor = vi.fn();
  const done = vi.fn(() => player.travel(80, successor));
  player.travel(300, done);
  player.cancel();
  expect(done).toHaveBeenCalledTimes(1);
  expect(player.remaining).toBe(80);
  player.finishAnimation();
  expect(successor.mock.calls).toEqual([[{ status: 'completed' }]]);
});
it('guards writes against replacement during geometry reads', () => {
  let replace = false;
  const write = vi.fn();
  const done = vi.fn();
  const player = new ChatboxRelativePlayer({
    read: () => {
      if (replace) {
        replace = false;
        player.cancel();
      }
      return { position: 0, maximum: 1000 };
    },
    write,
    settled: vi.fn(),
    reducedMotion: () => false,
  });
  player.travel(200, done);
  replace = true;
  frame();
  expect(write).not.toHaveBeenCalled();
  expect(done.mock.calls).toEqual([[{ status: 'cancelled' }]]);
});

it('cancelling from the old callback invalidates an interrupted start', () => {
  const { player, settled } = fixture();
  const old = vi.fn(() => player.cancel());
  const next = vi.fn();
  player.travel(300, old);
  player.travel(100, next);
  expect(old.mock.calls).toEqual([[{ status: 'cancelled' }]]);
  expect(next.mock.calls).toEqual([[{ status: 'cancelled' }]]);
  expect(player.running).toBe(false);
  expect(frames.size).toBe(0);
  expect(settled).toHaveBeenCalledTimes(1);
});
it('a successor from a cancellation callback supersedes the interrupted request', () => {
  const { player } = fixture();
  const successor = vi.fn();
  const interrupted = vi.fn();
  player.travel(300, () => player.travel(-80, successor));
  player.travel(100, interrupted);
  expect(interrupted.mock.calls).toEqual([[{ status: 'cancelled' }]]);
  expect(player.remaining).toBe(-80);
  expect(frames.size).toBe(1);
  player.finishAnimation();
  expect(successor.mock.calls).toEqual([[{ status: 'completed' }]]);
});
it('notifies settlement only once for a synchronously finished reentrant successor', () => {
  const { player, settled } = fixture();
  const successor = vi.fn();
  player.travel(300, () => {
    player.travel(80, successor);
    player.finishAnimation();
  });
  player.cancel();
  expect(successor.mock.calls).toEqual([[{ status: 'completed' }]]);
  expect(settled).toHaveBeenCalledTimes(1);
  expect(frames.size).toBe(0);
});
it.each([1000, -1000])(
  'accepts completion at the legal boundary for %s',
  (distance) => {
    const { player, geometry } = fixture(1000);
    const done = vi.fn();
    player.travel(distance * 2, done);
    for (let i = 0; i < 1000 && player.running; i++) frame();
    expect(geometry.position).toBe(distance > 0 ? geometry.maximum : 0);
    expect(done.mock.calls).toEqual([[{ status: 'completed' }]]);
    expect(frames.size).toBe(0);
  },
);
it('reads geometry once per frame and leaves the clock independent of compensation', () => {
  const { player, geometry, read } = fixture();
  player.travel(500, vi.fn());
  frame(10);
  expect(player.velocity).toBeCloseTo(60);
  const remaining = player.remaining;
  geometry.position += 100;
  read.mockClear();
  frame(20);
  expect(read).toHaveBeenCalledTimes(1);
  expect(player.velocity).toBeCloseTo(180);
  expect(player.remaining).toBeCloseTo(remaining - 2.4);
});
it('does not rewind the clock when a first RAF timestamp predates acceptance', () => {
  const { player } = fixture();
  now = 10;
  player.travel(500, vi.fn());
  frame(-5);
  expect(player.velocity).toBe(0);
  frame(15);
  expect(player.velocity).toBeCloseTo(60);
});
it('integrates constant velocity for the rest of a frame after reaching the speed cap', () => {
  const { player, geometry } = fixture();
  geometry.maximum = 10000;
  player.travel(8000, vi.fn());
  for (let i = 0; i < 12; i++) frame(32);
  expect(player.velocity).toBeCloseTo(2304);
  const previous = geometry.position;
  frame(32);
  expect(player.velocity).toBeCloseTo(2400);
  expect(geometry.position - previous).toBeCloseTo(2352 * 0.016 + 2400 * 0.016);
});
it('caps a delayed frame to the existing 32ms integration budget', () => {
  const { player, geometry } = fixture();
  player.travel(500, vi.fn());
  frame(1000);
  expect(player.velocity).toBeCloseTo(192);
  expect(geometry.position).toBeCloseTo(503.072);
  frame(16);
  expect(player.velocity).toBeCloseTo(288);
});
it('does not complete twice or overwrite a successor after a failed write', () => {
  const successor = vi.fn();
  const done = vi.fn(() => player.travel(80, successor));
  const player = new ChatboxRelativePlayer({
    read: () => ({ position: 500, maximum: 2000 }),
    write: () => {
      throw new Error('write failed');
    },
    settled: vi.fn(),
    reducedMotion: () => false,
  });
  player.travel(300, done);
  player.finishAnimation();
  expect(done.mock.calls).toEqual([[{ status: 'cancelled' }]]);
  expect(successor).not.toHaveBeenCalled();
  expect(player.remaining).toBe(80);
  expect(frames.size).toBe(1);
});
it('clips the final displacement exactly to the remaining signed distance', () => {
  const { player, geometry } = fixture();
  player.travel(900, vi.fn());
  for (let i = 0; i < 8; i++) frame();
  const start = geometry.position;
  const done = vi.fn();
  player.travel(0.25, done);
  frame();
  expect(geometry.position).toBeCloseTo(start + 0.25);
  expect(done.mock.calls).toEqual([[{ status: 'completed' }]]);
});

import { ChatboxHighlightMotion } from './chatbox-highlight-motion';
it('tracks overlapping animation lifetimes without early unlock', () => {
  const settled = vi.fn();
  const tracker = new ChatboxHighlightMotion(settled);
  const a = Object.assign(new EventTarget(), { cancel: vi.fn() });
  const b = Object.assign(new EventTarget(), { cancel: vi.fn() });
  tracker.track(a);
  tracker.track(b);
  a.dispatchEvent(new Event('finish'));
  expect(tracker.running).toBe(true);
  expect(settled).not.toHaveBeenCalled();
  b.dispatchEvent(new Event('cancel'));
  expect(tracker.running).toBe(false);
  expect(settled).toHaveBeenCalledTimes(1);
  tracker.track(a);
  tracker.cancel();
  a.dispatchEvent(new Event('cancel'));
  expect(tracker.running).toBe(false);
  expect(settled).toHaveBeenCalledTimes(1);
});
