import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { browserGapInterval, nativeGapInterval, type NativeIntervalEvent } from '../../services/history-interval';
import { GapDemand } from './gap-demand';

const bounds = { threadId: 7, left: 10, right: 100 };
describe('Gap interval component demand', () => {
  it('waits for registered initial notification and serializes wakes during loading', async () => {
    const events = new Subject<void>();
    const pending: Array<(value: number) => void> = [];
    const read = vi.fn(() => new Promise<number>((resolve) => pending.push(resolve)));
    const receive = vi.fn();
    const abort = new AbortController();
    const consumer = new GapDemand(events, abort.signal, read, receive, vi.fn());
    expect(events.observed).toBe(true);
    expect(read).not.toHaveBeenCalled();
    events.next(); events.next(); events.next();
    expect(read).toHaveBeenCalledTimes(1);
    pending[0](1);
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(2);
    abort.abort();
    pending[1](2);
    await Promise.resolve();
    expect(receive).toHaveBeenCalledExactlyOnceWith(1);
    expect(events.observed).toBe(false);
    consumer.destroy();
  });
  it('filters browser interval events and closes only its connection on abort', () => {
    const callbacks = new Map<string, (data: string) => void>();
    const close = vi.fn();
    const controller = new AbortController();
    const received = vi.fn();
    browserGapInterval(bounds, controller.signal, () => ({
      on: (type, callback) => { callbacks.set(type, callback); }, onError: () => {}, close,
    })).subscribe(received);
    const emit = callbacks.get('MESSAGE_HISTORY_INTERVAL');
    if (!emit) throw new Error('Missing event listener');
    emit(JSON.stringify({ threadId: 7, left: 100, right: 110 }));
    expect(received).not.toHaveBeenCalled();
    emit(JSON.stringify(bounds));
    expect(received).toHaveBeenCalledTimes(1);
    controller.abort();
    emit(JSON.stringify(bounds));
    expect(received).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('cancels late native registration and rejects late interval notifications', async () => {
    let emit: (event: NativeIntervalEvent) => void = () => {};
    let registered: (id: string) => void = () => {};
    const cancel = vi.fn(async (_id: string) => {});
    const received = vi.fn();
    const subscription = nativeGapInterval(bounds, new AbortController().signal, (callback) => {
      emit = callback;
      return new Promise<string>((resolve) => { registered = resolve; });
    }, cancel).subscribe(received);
    emit({ state: 'interval', thread_id: 7, left: 20, right: 30 });
    expect(received).toHaveBeenCalledTimes(1);
    subscription.unsubscribe();
    emit({ state: 'interval', thread_id: 7, left: bounds.left, right: bounds.right });
    registered('owned-request');
    await Promise.resolve();
    expect(received).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledExactlyOnceWith('owned-request');
  });
});
