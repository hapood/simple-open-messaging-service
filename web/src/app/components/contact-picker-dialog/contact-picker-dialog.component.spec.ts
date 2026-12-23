import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConversationService } from '../../services/conversation.service';
import { DialogRef } from '../../services/dialog-lifecycle';
import { ContactPickerDialogComponent } from './contact-picker-dialog.component';

import {
  createGroupConversation,
  createP2PConversation,
  displayThreadName,
} from '../../services/model';

const threads = [
  createP2PConversation({
    threadId: 7,
    account: 'bob',
    publisherNamespaceId: 4,
    profileRev: 5,
  }),
  createGroupConversation({
    threadId: 8,
    account: '!group12',
    publisherNamespaceId: 4,
    profileRev: 6,
    profile: { name: 'Group', bio: '', avatarDigest: null },
  }),
];

describe('ContactPickerDialogComponent', () => {
  const closeDialog = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ConversationService,
          useValue: { items: signal(threads) },
        },
        { provide: DialogRef, useValue: { close: closeDialog } },
      ],
    }).overrideComponent(ContactPickerDialogComponent, {
      set: { template: '' },
    });
  });

  it('offers visible peers and groups without exposing hidden conversation rows', () => {
    const store = signal([...threads, { ...threads[0], threadId: 9, visible: false }]);
    TestBed.overrideProvider(ConversationService, { useValue: { items: store } });
    const component = TestBed.createComponent(ContactPickerDialogComponent).componentInstance;
    expect(component.items()).toEqual(threads);
    store.set([{ ...threads[1], visible: false }, threads[0]]);
    expect(component.items()).toEqual([threads[0]]);
  });

  it.each(threads)(
    'selects $type synchronously from materialized thread fields',
    (thread) => {
      const component = TestBed.createComponent(
        ContactPickerDialogComponent,
      ).componentInstance;
      component.choose(thread);
      expect(closeDialog).toHaveBeenCalledExactlyOnceWith({
        target: {
          account: thread.account,
          namespaceId: thread.publisherNamespaceId,
          profileRev: thread.profileRev,
        },
        account: thread.account,
        name: displayThreadName(thread),
        bio: thread.profile.bio ?? '',
      });
    },
  );
});
