import { Observable } from 'rxjs';
import { awaitAbortable, firstValueFromAbortable } from './cancellation-scope';

describe('cancellation-scope abortable bridges', () => {
  it('unsubscribes owned observable work and refuses already aborted work', async () => {
    const controller = new AbortController();
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);
    const source = new Observable(subscribe);
    const pending = firstValueFromAbortable(source, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({
      name: 'AbortError',
    });
    controller.abort();
    await rejected;
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(() => firstValueFromAbortable(source, controller.signal)).toThrow();
    expect(subscribe).toHaveBeenCalledOnce();
  });

  it('detaches from shared promises while observing their late rejection', async () => {
    const controller = new AbortController();
    let fail!: (error: Error) => void;
    const work = new Promise<never>((_resolve, reject) => {
      fail = reject;
    });
    const pending = awaitAbortable(work, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({
      name: 'AbortError',
    });
    controller.abort();
    await rejected;
    fail(new Error('late failure'));
    await Promise.resolve();
  });
});
