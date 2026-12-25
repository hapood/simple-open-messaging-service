import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GalleryControls } from './gallery-controls';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('shows the desktop rail only near the bottom and tolerates brief exits', () => {
  const controls = new GalleryControls();
  controls.hover(false, false);
  expect(controls.rail()).toBe(false);
  controls.hover(true, false);
  controls.hover(false, false);
  vi.advanceTimersByTime(299);
  expect(controls.rail()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(controls.rail()).toBe(false);
  vi.advanceTimersByTime(1700);
  expect(controls.visible()).toBe(false);
  controls.destroy();
});

it('preserves the last known input mode for unknown pointer types', () => {
  const controls = new GalleryControls();
  controls.pointer('touch');
  controls.pointer('');
  expect(controls.touch()).toBe(true);
  controls.pointer('mouse');
  controls.pointer('');
  expect(controls.touch()).toBe(false);
  controls.destroy();
});

it('keeps explicit touch controls visible and adapts to a mouse without remounting', () => {
  const controls = new GalleryControls();
  controls.pointer('touch');
  controls.reveal();
  vi.advanceTimersByTime(2500);
  expect(controls.rail()).toBe(false);
  controls.toggle();
  vi.advanceTimersByTime(5000);
  expect(controls.rail()).toBe(true);
  controls.info.set(true);
  expect(controls.rail()).toBe(false);
  controls.info.set(false);
  controls.hover(false, false);
  expect(controls.rail()).toBe(false);
  controls.destroy();
  expect(vi.getTimerCount()).toBe(0);
});
