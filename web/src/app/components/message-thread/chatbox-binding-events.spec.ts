import { Subject } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { SourceTombs, type TombCommit } from './source-tombs';
import type { MessageTombs } from '../message-cards/message-entry.directive';

describe('Source-owned tomb lifetime', () => {
  it('shares demand and rejects late events after same-thread rebinding', () => {
    const commits = new Subject<TombCommit>();
    const controller = new AbortController();
    const owner = new SourceTombs(commits, controller.signal, 7);
    const received: MessageTombs[] = [];
    const one = owner.changes.subscribe((batch) => received.push(batch));
    const two = owner.changes.subscribe();
    expect(commits.observers).toHaveLength(1);
    commits.next({ threadId: 8, deletions: [{ seq: 1, type: 'USER_RETRACTION' }] });
    expect(received).toHaveLength(0);
    commits.next({ threadId: 7, deletions: [{ seq: 2, type: 'MODERATION_REMOVAL' }] });
    expect(received[0].get(2)).toBe('MODERATION_REMOVAL');
    // Binding replacement synchronously aborts the old lifetime before rebinding.
    controller.abort();
    expect(one.closed && two.closed).toBe(true);
    expect(commits.observed).toBe(false);
    const successor = new SourceTombs(commits, new AbortController().signal, 7);
    const nextReceived: MessageTombs[] = [];
    const next = successor.changes.subscribe((batch) => nextReceived.push(batch));
    commits.next({ threadId: 7, deletions: [{ seq: 3, type: 'USER_RETRACTION' }] });
    expect(received).toHaveLength(1);
    expect(nextReceived).toHaveLength(1);
    next.unsubscribe();
    expect(commits.observed).toBe(true);
    successor.destroy();
    expect(commits.observed).toBe(false);
    expect(commits.isStopped).toBe(false);
  });

  it('does not subscribe to an already aborted binding', () => {
    const commits = new Subject<TombCommit>();
    const controller = new AbortController();
    controller.abort();
    const owner = new SourceTombs(commits, controller.signal, 7);
    expect(owner.changes.subscribe().closed).toBe(true);
    expect(commits.observed).toBe(false);
  });

  it('rejects delivery during abort dispatch before its cleanup listener runs', () => {
    const commits = new Subject<TombCommit>();
    const controller = new AbortController();
    controller.signal.addEventListener('abort', () => {
      commits.next({ threadId: 7, deletions: [{ seq: 1, type: 'USER_RETRACTION' }] });
    });
    const owner = new SourceTombs(commits, controller.signal, 7);
    const received: MessageTombs[] = [];
    owner.changes.subscribe((batch) => received.push(batch));
    controller.abort();
    expect(received).toEqual([]);
    expect(commits.observed).toBe(false);
  });

  it('retains independent batches during reentrant delivery', () => {
    const commits = new Subject<TombCommit>();
    const owner = new SourceTombs(commits, new AbortController().signal, 7);
    const batches: number[][] = [];
    owner.changes.subscribe((batch) => {
      batches.push([...batch.keys()]);
      if (batch.has(1)) commits.next({ threadId: 7, deletions: [{ seq: 2, type: 'USER_RETRACTION' }] });
    });
    commits.next({ threadId: 7, deletions: [{ seq: 1, type: 'USER_RETRACTION' }] });
    expect(batches).toEqual([[1], [2]]);
    owner.destroy();
  });
});
