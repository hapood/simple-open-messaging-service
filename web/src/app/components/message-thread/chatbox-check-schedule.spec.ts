import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatboxCheckSchedule } from './chatbox-check-schedule';
import {
  ChatboxPendingChanges,
  consumeRecords,
} from './chatbox-pending-changes';
import { ChatboxKeyboardPadding } from './chatbox-keyboard-padding';
import type { KeyboardObservation } from '../../services/keyboard-observation';

afterEach(() => vi.useRealTimers());

describe('independent Chatbox checks', () => {
  it('coalesces from the first request rather than resetting a debounce', () => {
    vi.useFakeTimers();
    const check = vi.fn();
    const schedule = new ChatboxCheckSchedule(
      new AbortController().signal,
      check,
    );
    schedule.request();
    vi.advanceTimersByTime(80);
    schedule.request();
    vi.advanceTimersByTime(20);
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('retains inactive work without polling and retries through the throttle', () => {
    vi.useFakeTimers();
    let active = false;
    let pending = true;
    const check = vi.fn(() => {
      if (active) pending = false;
    });
    const schedule = new ChatboxCheckSchedule(
      new AbortController().signal,
      check,
    );
    schedule.request();
    vi.advanceTimersByTime(1000);
    expect(pending).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
    active = true;
    schedule.request();
    vi.advanceTimersByTime(99);
    expect(pending).toBe(true);
    vi.advanceTimersByTime(1);
    expect(pending).toBe(false);
  });

  it('keeps three independent deadlines and cancels all binding callbacks', () => {
    vi.useFakeTimers();
    const lifetime = new AbortController();
    const checks = [vi.fn(), vi.fn(), vi.fn()];
    const schedules = checks.map(
      (check) => new ChatboxCheckSchedule(lifetime.signal, check),
    );
    schedules[0].request();
    vi.advanceTimersByTime(50);
    schedules[1].request();
    schedules[2].request();
    vi.advanceTimersByTime(50);
    expect(checks[0]).toHaveBeenCalledTimes(1);
    expect(checks[1]).not.toHaveBeenCalled();
    lifetime.abort();
    schedules[0].request();
    vi.runAllTimers();
    expect(checks[1]).not.toHaveBeenCalled();
    expect(checks[2]).not.toHaveBeenCalled();
  });
});

describe('captured change identities', () => {
  it('keeps different UUIDs and preserves a replacement arriving during application', () => {
    const pending = new ChatboxPendingChanges();
    pending.enqueue({
      kind: 'entry',
      change: { kind: 'remove', renderId: 'a' },
    });
    pending.enqueue({
      kind: 'entry',
      change: { kind: 'remove', renderId: 'b' },
    });
    const captured = new Map(pending.entries);
    const replacement = { kind: 'replace' as const, renderId: 'a', items: [] };
    pending.enqueue({ kind: 'entry', change: replacement });
    consumeRecords(pending.entries, captured);
    expect([...pending.entries.values()]).toEqual([replacement]);
  });

  it('does not mix directional spinner admission with ordinary UUID records', () => {
    const pending = new ChatboxPendingChanges();
    for (const direction of ['older', 'newer'] as const)
      pending.enqueue({
        kind: 'spinner',
        change: {
          kind: 'spinner-result',
          items: [],
          hasMore: false,
          request: {
            renderId: direction,
            requestId: direction,
            cursor: 5,
            direction,
            slot: direction === 'older' ? 'top-spinner' : 'bottom-spinner',
          },
        },
      });
    expect(pending.ordinaryPending).toBe(false);
    expect(pending.auxiliary.size).toBe(2);
    const captured = new Map([
      ['top-spinner' as const, pending.auxiliary.get('top-spinner')!],
    ]);
    consumeRecords(pending.auxiliary, captured);
    expect(pending.auxiliary.has('bottom-spinner')).toBe(true);
  });
});

it('uses measured legacy native geometry without asserting animation completion', () => {
  const request = vi.fn();
  const keyboard = new ChatboxKeyboardPadding(request);
  const observation: KeyboardObservation = {
    source: 'android-visible-frame',
    bottomOcclusion: 120,
    targetBottomOcclusion: 120,
    estimatedVelocity: null,
    timestamp: 0,
    phase: 'settled',
    duration: null,
    animationId: null,
    rawWindowIme: null,
    viewport: { height: 680, offsetTop: 0, layoutHeight: 800 },
  };
  keyboard.observe(observation);
  keyboard.observe(observation);
  keyboard.observe({ ...observation, bottomOcclusion: 150, targetBottomOcclusion: 150 });
  expect(request.mock.calls.map(([change]) => change.deltaPx)).toEqual([
    120, 30,
  ]);
  expect(observation.targetBottomOcclusion).toBe(120);
  expect(observation.phase).toBe('settled');
});
