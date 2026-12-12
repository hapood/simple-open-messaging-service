import { describe, expect, it, vi } from 'vitest';
import { Observable, Subject } from 'rxjs';
import { MessageSubscription } from './message-subscription';

describe('MessageSubscription binding ownership', () => {
  it('releases demand once and never revives a destroyed consumer', () => {
    const teardown = vi.fn();
    const demand = vi.fn(() => new Observable<number>(() => teardown));
    const row = new MessageSubscription('gap', demand, vi.fn(), vi.fn());
    row.mount();
    row.destroy();
    row.destroy();
    row.retry();
    row.mount();
    expect(teardown).toHaveBeenCalledTimes(1);
    expect(demand).toHaveBeenCalledTimes(1);
  });

  it('does not deliver old binding values to a new consumer', () => {
    const oldSource = new Subject<number>();
    const newSource = new Subject<number>();
    const oldReceive = vi.fn();
    const newReceive = vi.fn();
    const oldRow = new MessageSubscription('spinner', () => oldSource, oldReceive, vi.fn());
    oldRow.mount();
    oldRow.destroy();
    const newRow = new MessageSubscription('spinner', () => newSource, newReceive, vi.fn());
    newRow.mount();
    oldSource.next(1);
    newSource.next(2);
    expect(oldReceive).not.toHaveBeenCalled();
    expect(newReceive).toHaveBeenCalledWith(2);
    newRow.destroy();
  });
});
