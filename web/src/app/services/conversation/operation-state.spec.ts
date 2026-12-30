import { of, Subject } from 'rxjs';
import { ConversationOperationState } from './operation-state';
import type { ConversationOperationEvent } from './operation-state';

describe('ConversationOperationState', () => {
  it('emits pending then success for a zero-code response', async () => {
    const state = new ConversationOperationState();
    const recorded: ConversationOperationEvent[] = [];
    state.events$.subscribe((event) => recorded.push(event));
    const response = new Subject<{ code: number }>();

    state.track(1, 'alias', 'First', () => response).subscribe();
    response.next({ code: 0 });

    expect(recorded.map((event) => event.phase)).toEqual([
      'pending',
      'success',
    ]);
    expect(recorded[0]).toMatchObject({
      threadId: 1,
      key: 'alias',
      nextValue: 'First',
    });
    state.destroy();
  });

  it('emits failed for a business rejection or request error', () => {
    const state = new ConversationOperationState();
    const recorded: ConversationOperationEvent[] = [];
    state.events$.subscribe((event) => recorded.push(event));
    state
      .track(1, 'mute', true, () => of({ code: 10000 }))
      .subscribe();
    state
      .track(2, 'block', false, () => {
        throw new Error('network unavailable');
      })
      .subscribe({ error: () => undefined });

    expect(recorded.map((event) => event.phase)).toEqual([
      'pending',
      'failed',
      'pending',
      'failed',
    ]);
    state.destroy();
  });

  it('emits cancelled when the consumer unsubscribes before settlement', () => {
    const state = new ConversationOperationState();
    const recorded: ConversationOperationEvent[] = [];
    state.events$.subscribe((event) => recorded.push(event));
    const response = new Subject<{ code: number }>();

    const subscription = state
      .track(1, 'read', 12, () => response)
      .subscribe();
    subscription.unsubscribe();

    expect(recorded.map((event) => event.phase)).toEqual([
      'pending',
      'cancelled',
    ]);
    state.destroy();
  });
});
