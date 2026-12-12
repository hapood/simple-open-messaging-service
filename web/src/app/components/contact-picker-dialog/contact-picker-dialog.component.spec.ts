import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConversationListService } from '../../services/conversation-list.service';
import { DIALOG_REF } from '../../services/dialog-lifecycle';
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
          provide: ConversationListService,
          useValue: { items: signal(threads) },
        },
        { provide: DIALOG_REF, useValue: { close: closeDialog } },
      ],
    }).overrideComponent(ContactPickerDialogComponent, {
      set: { template: '' },
    });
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
