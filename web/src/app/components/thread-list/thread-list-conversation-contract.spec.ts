import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import { ComposerDraftService } from '../../services/composer-draft.service';
import { ConversationService } from '../../services/conversation.service';
import { DialogService } from '../../services/dialog.service';
import { LanguageService } from '../../services/language.service';
import { createGroupConversation, createP2PConversation, type ConversationItem } from '../../services/model';
import { SendingTaskPresentation } from '../../services/sending-task-presentation.service';
import { ThreadListComponent } from './thread-list.component';

describe('ThreadList committed conversation contract', () => {
  const items = signal<ConversationItem[]>([]);
  const activeThreadId = signal<number | undefined>(undefined);
  const load = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    items.set([]);
    activeThreadId.set(undefined);
    load.mockClear();
    TestBed.configureTestingModule({
      providers: [
        { provide: ConversationService, useValue: { items, status: signal('READY'), error: signal(''), load } },
        { provide: ChatboxActivationService, useValue: { activeThreadId } },
        { provide: ComposerDraftService, useValue: { get: () => undefined, displayText: () => '' } },
        { provide: SendingTaskPresentation, useValue: {} },
        { provide: DialogService, useValue: {} },
        { provide: LanguageService, useValue: { lang: signal('en') } },
        { provide: TranslocoService, useValue: { translate: (key: string) => key } },
      ],
    }).overrideComponent(ThreadListComponent, { set: { template: '', imports: [] } });
  });

  it('filters visibility before search without changing committed ordering or facts', () => {
    const visible = createP2PConversation({ publisherNamespaceId: 1, profileRev: 1, threadId: 1, account: 'alice', alias: 'Alice' });
    const hidden = createP2PConversation({ publisherNamespaceId: 1, profileRev: 1, threadId: 2, account: 'alice-hidden', visible: false });
    const group = createGroupConversation({ publisherNamespaceId: 1, profileRev: 1, threadId: 3, account: '!group', alias: 'Alice group' });
    items.set([group, hidden, visible]);
    const fixture = TestBed.createComponent(ThreadListComponent);
    fixture.componentRef.setInput('searchText', ' ALICE ');
    expect(fixture.componentInstance.filteredThreadList()).toEqual([group, visible]);
    expect(items()).toEqual([group, hidden, visible]);
    items.set([{ ...group, visible: false }, visible]);
    expect(fixture.componentInstance.filteredThreadList()).toEqual([visible]);
  });

  it('keeps unread facts for the active row and delegates group selection to its owner', () => {
    const group = createGroupConversation({ publisherNamespaceId: 1, profileRev: 1, threadId: 7, account: '!group', unreadCount: 8 });
    items.set([group]);
    activeThreadId.set(7);
    const fixture = TestBed.createComponent(ThreadListComponent);
    const component = fixture.componentInstance;
    const selected = vi.fn();
    component.onSelect.subscribe(selected);
    expect(component.activeThreadId()).toBe(7);
    expect(component.presentedUnread(group)).toBe(8);
    component.onUsrTrdClick(group);
    expect(selected).toHaveBeenCalledExactlyOnceWith(group);
    expect(items()[0].unreadCount).toBe(8);
    expect(load).not.toHaveBeenCalled();
  });
});
