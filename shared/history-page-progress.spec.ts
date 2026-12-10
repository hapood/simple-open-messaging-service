import { describe, expect, it } from 'vitest';
import { historyPageProgress } from './history-page-progress.js';

const older = (overrides: Partial<Parameters<typeof historyPageProgress>[0]> = {}) =>
  historyPageProgress({
    direction: 'older', cursor: 101, through: 1, scannedThrough: 1,
    hasMore: false, lower: 0, upper: 100, ...overrides,
  });
const newer = (overrides: Partial<Parameters<typeof historyPageProgress>[0]> = {}) =>
  historyPageProgress({
    direction: 'newer', cursor: 0, through: 100, scannedThrough: 100,
    hasMore: false, lower: 0, upper: 100, ...overrides,
  });

describe('directional request evidence', () => {
  it.each(['older', 'newer'] as const)('preserves history beyond a completed local %s request', (direction) => {
    const result = historyPageProgress({ direction, cursor: direction === 'older' ? 81 : 20,
      through: direction === 'older' ? 41 : 60,
      scannedThrough: direction === 'older' ? 41 : 60,
      hasMore: false, lower: 0, upper: 100 });
    expect(result.hasMore).toBe(true);
    expect(result.scan).toEqual(direction === 'older' ? { left: 40, right: 80 } : { left: 20, right: 60 });
  });

  it('covers a completed request through its end when the server clipped the scan', () => {
    // Requested (0,100], scanned to 80, no more pages: (80,100] is empty history, not a gap.
    expect(newer({ scannedThrough: 80 })).toEqual({
      scan: { left: 0, right: 100 }, reported: { left: 0, right: 80 }, hasMore: false,
    });
    expect(older({ scannedThrough: 51 })).toEqual({
      scan: { left: 0, right: 100 }, reported: { left: 50, right: 100 }, hasMore: false,
    });
  });

  it('confirms only the scanned coordinates of a partial page', () => {
    expect(newer({ scannedThrough: 50, hasMore: true })).toEqual({
      scan: { left: 0, right: 50 }, reported: { left: 0, right: 50 }, hasMore: true,
    });
    expect(older({ scannedThrough: 51, hasMore: true })).toEqual({
      scan: { left: 50, right: 100 }, reported: { left: 50, right: 100 }, hasMore: true,
    });
  });

  it('does not infer completion from an endpoint when hasMore is true', () => {
    expect(newer({ hasMore: true }).hasMore).toBe(true);
    expect(older({ hasMore: true }).hasMore).toBe(true);
  });

  it('rejects evidence that contradicts the request', () => {
    expect(() => newer({ scannedThrough: 101 })).toThrow('escaped request bounds');
    expect(() => older({ scannedThrough: 0 })).toThrow('escaped request bounds');
    expect(() => newer({ scannedThrough: 0, hasMore: true })).toThrow('made no progress');
    expect(() => newer({ through: 0 })).toThrow('request is empty');
    expect(() => older({ through: 101 })).toThrow('request is empty');
    expect(() => newer({ scannedThrough: 1.5 })).toThrow('invalid history progress');
  });
});
