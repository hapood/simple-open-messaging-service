import { Subject } from 'rxjs';
import type { StandardResponse } from '../../services/model';
import type { ThreadAliasApplied } from '../../../../../shared/thread-attention';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  ConversationService,
  type PeerConversationFacts,
} from '../../services/conversation.service';
import { DialogRef } from '../../services/dialog-lifecycle';
import { createP2PConversation } from '../../services/model';
import { ThreadAliasEditorComponent } from './thread-alias-editor.component';

describe('ThreadAliasEditorComponent', () => {
  let fixture: ComponentFixture<ThreadAliasEditorComponent>;
  let comp: ThreadAliasEditorComponent;
  let response: Subject<StandardResponse<ThreadAliasApplied>>;
  let save: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    response = new Subject();
    save = vi.fn().mockReturnValue(response);
    const { conversationState, ...facts } = createP2PConversation({
      threadId: 5,
      account: 'peer',
      publisherNamespaceId: 0,
      profileRev: 1,
      profile: { name: 'Peer', bio: '', avatarDigest: null },
    });
    const conversation: PeerConversationFacts = {
      ...facts,
      relationshipStatus: 'normal',
      displayName: 'Peer',
    };
    TestBed.configureTestingModule({
      imports: [ThreadAliasEditorComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: DialogRef,
          useValue: new DialogRef(vi.fn(), new AbortController().signal),
        },
        {
          provide: ConversationService,
          useValue: {
            conversation: signal(conversation),
            setAlias: save,
          },
        },
      ],
    }).overrideComponent(ThreadAliasEditorComponent, {
      set: { template: '<input #aliasInput />' },
    });
    fixture = TestBed.createComponent(ThreadAliasEditorComponent);
    fixture.componentRef.setInput('conversation', conversation);
    comp = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('publishes only the normalized successful response and blocks duplicate submissions', () => {
    comp.start();
    comp.draft.set('  New  ');
    comp.save();
    comp.save();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ threadId: 5, alias: '  New  ' });
    expect(comp.draft()).toBe('  New  ');
    response.next({
      code: 0,
      message: '',
      data: { threadId: 5, threadFeedId: 9, alias: 'New' },
    });
    expect(comp.editing()).toBe(false);
    expect(comp.draft()).toBe('');
  });

  it('keeps failed drafts private and available for retry', () => {
    comp.start();
    comp.draft.set('Draft');
    comp.save();
    response.error(new Error('offline'));
    expect(comp.draft()).toBe('Draft');
    expect(comp.editing()).toBe(true);
    expect(comp.failed()).toBe(true);
    expect(comp.saving()).toBe(false);
  });

  it('does not clear text entered after submission and accepts explicit clears', () => {
    comp.start();
    comp.draft.set('');
    comp.save();
    comp.draft.set('Next draft');
    response.next({
      code: 0,
      message: '',
      data: { threadId: 5, threadFeedId: 10, alias: null },
    });
    expect(comp.editing()).toBe(true);
    expect(comp.draft()).toBe('Next draft');

    // The submitted editor clears when the same draft is still current.
    comp.start();
    comp.draft.set('');
    comp.save();
    response.next({
      code: 0,
      message: '',
      data: { threadId: 5, threadFeedId: 11, alias: null },
    });
    expect(comp.editing()).toBe(false);
    expect(comp.draft()).toBe('');
  });

  it('does not publish business rejections', () => {
    comp.start();
    comp.draft.set('Draft');
    comp.save();
    response.next({ code: 1, message: 'rejected' });
    expect(comp.failed()).toBe(true);
    expect(comp.editing()).toBe(true);
  });

  it('focuses the alias input after entering edit mode', () => {
    let frame: FrameRequestCallback | undefined;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frame = callback;
      return 1;
    });
    const input = fixture.nativeElement.querySelector(
      'input',
    ) as HTMLInputElement;
    const focus = vi.spyOn(input, 'focus');
    comp.start();
    frame?.(0);
    expect(focus).toHaveBeenCalledOnce();
  });
});
