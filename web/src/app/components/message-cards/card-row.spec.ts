import { parseSourceMessage } from '../message-thread/source-message';
import '@angular/compiler';
import { Injector, runInInjectionContext, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { describe, expect, it } from 'vitest';
import type {
  EntryChange,
  MessageEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import {
  MessageEntryDirective,
  type MessageTombs,
} from './message-entry.directive';
import { CardRow } from './card-row';

class TestCard extends CardRow {
  openAllowed() {
    return this.canOpen();
  }
}

describe('single-message card bindings', () => {
  it('uses local sequence for selection and tombs, and blocks activation during deferred removal', () => {
    const tomb = new Subject<MessageTombs>();
    const binding = new AbortController();
    const bindingSignal = signal(binding.signal);
    const injector = Injector.create({
      providers: [
        { provide: MessageEntryDirective, useValue: { tomb, bindingSignal } },
      ],
    });
    const entry = signal<MessageEntry>({
      kind: 'message',
      renderId: 'card',
      selections: signal(new Set([11])),
      view: { isGroupStart: true, isShowHead: false, hasAvatarColumn: false, groupPosition: 'single' },
      message: parseSourceMessage({
        seq: 7,
        originSeq: 11,
        namespaceId: 0,
        publisherNamespaceId: 0,
        profileNamespaceId: 0,
        profileRev: 1,
        creator: { account: 'alice', namespaceId: 0 },
        contentType: 'LINK',
        content: 'https://example.org',
        threadId: 5,
        createdAt: 1,
        updatedAt: 1,
        isDeleted: false,
        localState: 'READY',
      }),
    });
    const selectionMode = signal(false);
    const row = runInInjectionContext(injector, () => new TestCard());
    Object.assign(row, { entry, selectionMode });
    const changes: EntryChange[] = [];
    row.entryChange.subscribe((change) => changes.push(change));
    expect(row.selected()).toBe(false);
    entry.update((current) => ({
      ...current,
      selections: signal(new Set([7])),
    }));
    expect(row.selected()).toBe(true);
    tomb.next(new Map([[11, 'USER_RETRACTION']]));
    expect(row.openAllowed()).toBe(true);
    selectionMode.set(true);
    expect(row.openAllowed()).toBe(false);
    selectionMode.set(false);
    tomb.next(new Map([[7, 'USER_RETRACTION']]));
    tomb.next(new Map([[7, 'USER_RETRACTION']]));
    expect(row.openAllowed()).toBe(false);
    expect(changes).toEqual([{ kind: 'remove', renderId: 'card' }]);
    const next = new AbortController();
    bindingSignal.set(next.signal);
    expect(row.openAllowed()).toBe(true);
    next.abort();
    expect(row.openAllowed()).toBe(false);
    injector.destroy();
  });
});
