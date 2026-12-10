import { describe, expect, it } from 'vitest';
import { projectMessageHistoryItems } from './message-history-page.js';

describe('chronological history items', () => {
  it('orders descending rows and clips gap facts to the scan', () => {
    expect(projectMessageHistoryItems({ left: 10, right: 30 }, [{ seq: 30 }, { seq: 11 }], [
      { left: 12, right: 20, recoverable: true },
      { left: 20, right: 29, recoverable: false },
    ])).toEqual([
      { kind: 'message', message: { seq: 11 } },
      { kind: 'gap', left: 12, right: 20, recoverable: true },
      { kind: 'gap', left: 20, right: 29, recoverable: false },
      { kind: 'message', message: { seq: 30 } },
    ]);
    expect(projectMessageHistoryItems({ left: 10, right: 20 }, [], [
      { left: 0, right: 100, recoverable: true },
    ])).toEqual([{ kind: 'gap', left: 10, right: 20, recoverable: true }]);
  });

  it('does not invent gaps for sparse or tomb-filtered rows', () => {
    expect(projectMessageHistoryItems({ left: 0, right: 100 }, [], [])).toEqual([]);
    expect(projectMessageHistoryItems({ left: 0, right: 100 }, [{ seq: 50 }], []))
      .toEqual([{ kind: 'message', message: { seq: 50 } }]);
  });

  it('merges shared gap endpoints but not a one-coordinate separation', () => {
    expect(projectMessageHistoryItems({ left: 0, right: 20 }, [], [
      { left: 0, right: 5, recoverable: true },
      { left: 5, right: 10, recoverable: true },
      { left: 11, right: 20, recoverable: true },
    ])).toEqual([
      { kind: 'gap', left: 0, right: 10, recoverable: true },
      { kind: 'gap', left: 11, right: 20, recoverable: true },
    ]);
  });

  it('excludes cursor zero and includes a gap right endpoint', () => {
    expect(() => projectMessageHistoryItems({ left: 0, right: 10 }, [{ seq: 0 }], []))
      .toThrow('outside history scan');
    expect(() => projectMessageHistoryItems({ left: 0, right: 10 }, [{ seq: 10 }], [
      { left: 5, right: 10, recoverable: true },
    ])).toThrow('overlaps history gap');
  });
});
