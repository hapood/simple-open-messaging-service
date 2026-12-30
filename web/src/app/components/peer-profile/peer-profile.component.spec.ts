import { AsyncPipe } from '@angular/common';
import {
  NO_ERRORS_SCHEMA,
  provideZonelessChangeDetection,
  signal,
  WritableSignal,
} from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { stubProfileWatchEngine } from '../../services/profile-watch-engine.test-helper';
import { provideTransloco, TranslocoPipe } from '@jsverse/transloco';
import { EMPTY, Subject } from 'rxjs';
import type { Mock } from 'vitest';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { NamespaceDomainPipe } from '../../pipes/namespace-domain.pipe';
import {
  ConversationService,
  type PeerConversationFacts,
} from '../../services/conversation.service';
import { DialogRef } from '../../services/dialog-lifecycle';
import { DialogService } from '../../services/dialog.service';
import { RelationshipService } from '../../services/relationship.service';
import { createP2PConversation } from '../../services/model';
import { NavStateMachineService } from '../../services/nav-state.service';
import { PanelDialogController } from '../../services/panel-dialog.service';
import { ProfileNamespaceRepository } from '../../services/profile-namespace-store.service';
import { ToastService } from '../../services/toast.service';
import { ContactCardShareService } from '../../services/contact-card-share.service';
import type { ProfileNamespaceBinding } from '../../services/client-storage.types';
import { PeerProfileComponent } from './peer-profile.component';

/** Derive authoritative peer facts from the shared conversation fixture. */
function peerFacts(over: {
  relationshipStatus?: PeerConversationFacts['relationshipStatus'];
}): { facts: PeerConversationFacts; signal: WritableSignal<PeerConversationFacts> } {
  const { conversationState, ...fields } = createP2PConversation({
    threadId: 5,
    account: 'alice',
    publisherNamespaceId: 0,
    profileRev: 7,
    profile: { name: 'Alice', bio: '', avatarDigest: null },
  });
  const facts: PeerConversationFacts = {
    ...fields,
    relationshipStatus: over.relationshipStatus ?? 'normal',
    displayName: 'Alice',
  };
  return { facts, signal: signal(facts) };
}

describe('PeerProfileComponent', () => {
  let comp: PeerProfileComponent;
  let fixture: ComponentFixture<PeerProfileComponent>;
  let binding: Subject<ProfileNamespaceBinding>;
  let resolve: Mock;
  let facts: WritableSignal<PeerConversationFacts>;
  let closeDialog: Mock;
  let openSearch: Mock;
  let shareContact: Mock;
  let setMuted: Mock;
  let setPinned: Mock;
  let setBlocked: Mock;
  let revokeRelationship: Mock;

  beforeEach(() => {
    binding = new Subject<ProfileNamespaceBinding>();
    binding.next({
      publisherNamespaceId: 0,
      profileNamespaceId: 0,
      domain: 'chat.example.test',
      rootPublicKey: null,
      updateFeedId: 1,
      changeSeq: 0,
      expired: false,
      status: 'ACTIVE',
      refreshedAt: 1,
    });
    resolve = vi.fn(() => binding.asObservable());
    closeDialog = vi.fn();
    openSearch = vi.fn();
    shareContact = vi.fn(() => EMPTY);
    setMuted = vi.fn(() => EMPTY);
    setPinned = vi.fn(() => EMPTY);
    setBlocked = vi.fn(() => EMPTY);
    revokeRelationship = vi.fn(() => EMPTY);
    facts = peerFacts({}).signal;

    TestBed.configureTestingModule({
      providers: [
        ...stubProfileWatchEngine().providers,
        {
          provide: PanelDialogController,
          useValue: {
            opened: vi.fn(),
            closed: vi.fn(),
          },
        },
        {
          provide: DialogRef,
          useValue: { close: closeDialog, signal: new AbortController().signal },
        },
        provideZonelessChangeDetection(),
        provideTransloco({
          config: {
            availableLangs: [
              { id: 'en', label: 'English' },
              { id: 'zh-CN', label: '简体中文' },
            ],
            defaultLang: 'en',
            reRenderOnLangChange: true,
          },
          loader: InlineTranslocoLoader,
        }),
        PeerProfileComponent,
        { provide: ProfileNamespaceRepository, useValue: { resolve } },
        {
          provide: ConversationService,
          useValue: {
            observePeer: (_threadId: number, signal: AbortSignal) => {
              signal.throwIfAborted();
              return facts;
            },
            setMuted,
            setPinned,
            setBlocked,
          },
        },
        { provide: RelationshipService, useValue: { revokeRelationship } },
        { provide: DialogService, useValue: {} },
        { provide: ToastService, useValue: {} },
        { provide: ContactCardShareService, useValue: { open: shareContact } },
        {
          provide: NavStateMachineService,
          useValue: { closeDialog, openSearch },
        },
      ],
    })
      // Render the real template while keeping child components and Material
      // controls outside this component's test boundary.
      .overrideComponent(PeerProfileComponent, {
        set: {
          imports: [AsyncPipe, NamespaceDomainPipe, TranslocoPipe],
          schemas: [NO_ERRORS_SCHEMA],
        },
      });
    fixture = TestBed.createComponent(PeerProfileComponent);
    comp = fixture.componentInstance;
    fixture.componentRef.setInput('threadId', 5);
    fixture.detectChanges();
  });
  afterEach(() => TestBed.resetTestingModule());

  it('resolves the peer facts from the observed conversation', () => {
    expect(comp.peer()?.account).toBe('alice');
    expect(comp.conversation().displayName).toBe('Alice');
  });

  it('closes the profile panel when navigating back', () => {
    comp.goBack();
    expect(closeDialog).toHaveBeenCalled();
  });

  it('closes the panel and opens in-chat search', () => {
    comp.openSearch();

    expect(closeDialog).toHaveBeenCalled();
    expect(openSearch).toHaveBeenCalled();
  });

  it('shares the open P2P contact', () => {
    comp.shareContact();

    expect(shareContact).toHaveBeenCalledExactlyOnceWith(
      facts(),
      expect.anything(),
    );
  });

  it('persists mute and pin through the conversation commands', () => {
    comp.setMuted(true);
    expect(setMuted).toHaveBeenCalledWith({ threadId: 5, muted: true });

    comp.setPinned(true);
    expect(setPinned).toHaveBeenCalledWith({ threadId: 5, pinned: true });
  });

  it('blocks through the conversation command', () => {
    comp.setBlocked(true);

    expect(setBlocked).toHaveBeenCalledWith({ threadId: 5, blocked: true });
  });

  it('keeps only conversation preferences after the friendship ends', () => {
    facts.update((current) => ({
      ...current,
      relationshipStatus: 'non-friend',
    }));

    expect(comp.nonFriend()).toBe(true);
    comp.shareContact();
    comp.setBlocked(true);

    expect(shareContact).not.toHaveBeenCalled();
    expect(setBlocked).not.toHaveBeenCalled();
  });
});
