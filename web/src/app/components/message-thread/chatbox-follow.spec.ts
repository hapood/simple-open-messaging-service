import { afterEach, describe, expect, it, vi } from 'vitest';
import { atAppliedBottom, ChatboxFollow, followDistance } from './chatbox-follow';

describe('Chatbox live tail', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('requires applied newest evidence and contact, including residual displacement', () => {
    const geometry = { maximum: 500, position: 500 };
    expect(atAppliedBottom(false, geometry)).toBe(false);
    expect(atAppliedBottom(true, geometry)).toBe(true);
    expect(atAppliedBottom(true, { ...geometry, position: 499.5 })).toBe(true);
    expect(atAppliedBottom(true, { ...geometry, position: 498 })).toBe(false);
    expect(atAppliedBottom(true, { ...geometry, position: 502 })).toBe(false);
  });

  it('aggregates growth without extending the deadline', () => {
    vi.useFakeTimers();
    const follow = new ChatboxFollow();
    const accept = vi.fn();
    follow.add(200, accept);
    vi.advanceTimersByTime(119);
    follow.add(151, accept);
    expect(accept).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(accept).toHaveBeenCalledWith(351);
    expect(follow.collecting).toBe(false);
  });

  it('does not revive cancelled work on refocus', () => {
    vi.useFakeTimers();
    const follow = new ChatboxFollow();
    const accept = vi.fn();
    follow.add(400, accept);
    follow.cancel();
    vi.advanceTimersByTime(120);
    expect(accept).not.toHaveBeenCalled();
    follow.add(30, accept);
    vi.advanceTimersByTime(120);
    expect(accept).toHaveBeenCalledWith(30);
  });

  it('limits oversized growth to a clamped reveal, not a jump', () => {
    const geometry = { maximum: 900, position: 500 };
    expect(followDistance(geometry, 500, 350)).toBe(400);
    expect(followDistance(geometry, 500, 351)).toBe(20);
    expect(followDistance({ ...geometry, position: 890 }, 500, 351)).toBe(10);
  });
});
