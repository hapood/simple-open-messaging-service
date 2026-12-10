import { describe, expect, it } from 'vitest';
import {
  reduceMessageRanges,
  type MessageRange,
} from '../../web/src/app/services/message-range.js';
import {
  extendHistoryRanges,
  reduceHistoryRanges,
  type HistoryRange,
} from './history-range.js';

const stateMap = {
  COVERED: 'LOCAL_COVERED', PENDING: 'SERVER_PENDING', UNAVAILABLE: 'SERVER_UNAVAILABLE',
} as const;
const client = (ranges: readonly HistoryRange[]): MessageRange[] => ranges.map((range) => ({
  ...range, threadId: 7, state: stateMap[range.state],
}));

describe('server and browser history range parity', () => {
  it('initializes unknown history from zero without claiming coverage', () => {
    expect(extendHistoryRanges([], 0)).toEqual([]);
    expect(extendHistoryRanges([], 120)).toEqual([
      { left: 0, right: 120, state: 'PENDING' },
    ]);
    expect(reduceHistoryRanges(extendHistoryRanges([], 120),
      { left: 110, right: 120 }, [])).toEqual([
        { left: 0, right: 110, state: 'PENDING' },
        { left: 110, right: 120, state: 'COVERED' },
      ]);
  });

  it('extends only pending history and rejects missing classified prefixes', () => {
    const ranges: HistoryRange[] = [
      { left: 0, right: 80, state: 'COVERED' },
      { left: 80, right: 100, state: 'PENDING' },
    ];
    expect(extendHistoryRanges(ranges, 120)).toEqual([
      { left: 0, right: 80, state: 'COVERED' },
      { left: 80, right: 120, state: 'PENDING' },
    ]);
    expect(extendHistoryRanges(ranges, 90)).toEqual(ranges);
    expect(() => extendHistoryRanges([{ left: 80, right: 100, state: 'COVERED' }], 100))
      .toThrow('continuous from zero');
  });
  const current: HistoryRange[] = [
    { left: 0, right: 10, state: 'PENDING' },
    { left: 10, right: 15, state: 'COVERED' },
    { left: 15, right: 20, state: 'UNAVAILABLE' },
    { left: 20, right: 30, state: 'PENDING' },
  ];

  it('matches every bounded sparse scan across classified and unknown coordinates', () => {
    for (let left = 0; left < 35; left++) {
      for (let right = left + 1; right <= 35; right++) {
        for (const state of ['PENDING', 'UNAVAILABLE'] as const) {
          const scan = { left, right };
          const gaps: HistoryRange[] = [{ left: 0, right: 40, state }];
          expect(client(reduceHistoryRanges(current, scan, gaps))).toEqual(
            reduceMessageRanges({ threadId: 7, current: client(current), scan,
              gaps: [{ left: 0, right: 40, state: stateMap[state] }], messageSeqs: [] }),
          );
        }
        const scan = { left, right };
        expect(client(reduceHistoryRanges(current, scan, []))).toEqual(
          reduceMessageRanges({ threadId: 7, current: client(current), scan, gaps: [], messageSeqs: [] }),
        );
      }
    }
  });

  it('does not resolve either unrequested side of a gap', () => {
    expect(reduceHistoryRanges([{ left: 0, right: 100, state: 'PENDING' }],
      { left: 20, right: 40 }, [])).toEqual([
        { left: 0, right: 20, state: 'PENDING' },
        { left: 20, right: 40, state: 'COVERED' },
        { left: 40, right: 100, state: 'PENDING' },
      ]);
  });
});
