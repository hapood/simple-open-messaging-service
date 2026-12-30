import { HttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { EMPTY, Subject } from 'rxjs';
import { ConversationService } from '../../services/conversation.service';
import { PanelDialogController } from '../../services/panel-dialog.service';
import { DialogRef } from '../../services/dialog-lifecycle';
import { provideDialogComponents } from '../../services/dialog-component-registry';
import { DialogService } from '../../services/dialog.service';
import { GroupService } from '../../services/group.service';
import { MemberProfileRepository } from '../../services/member-profile-store.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import { SessionStateService } from '../../services/session-state.service';
import type { ComponentFixture } from '@angular/core/testing';
import { GroupInfoComponent } from './group-info.component';

import { ContactCardShareService } from '../../services/contact-card-share.service';
import {
  createGroupConversation,
  type ConversationItem,
} from '../../services/model';
import { ProfileNamespaceRepository } from '../../services/profile-namespace-store.service';
import { ToastService } from '../../services/toast.service';
import type { ProfileNamespaceBinding } from '../../services/client-storage.types';

describe('GroupInfoComponent reactive display identity', () => {
  const group = (threadId: number, namespaceId: number) =>
    createGroupConversation({
      threadId,
      account: '!room',
      publisherNamespaceId: namespaceId,
      profileRev: 0,
      profile: { name: 'Room', bio: '', avatarDigest: null },
      conversationState: 'READ_ONLY',
    });
  let component: GroupInfoComponent;
  let fixture: ComponentFixture<GroupInfoComponent>;
  let items: ReturnType<typeof signal<ConversationItem[]>>;
  let activeThreadId: ReturnType<typeof signal<number | undefined>>;
  let first: Subject<ProfileNamespaceBinding>;
  let second: Subject<ProfileNamespaceBinding>;
  let resolve: ReturnType<typeof vi.fn>;

  const binding = (
    domain: string | null,
    status: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE',
  ) => ({
    publisherNamespaceId: 0,
    profileNamespaceId: 7,
    domain,
    status,
    rootPublicKey: null,
    updateFeedId: 1,
    changeSeq: 1,
    expired: false,
    refreshedAt: 1,
  });

  beforeEach(() => {
    items = signal([group(42, 7), group(43, 0)]);
    activeThreadId = signal<number | undefined>(42);
    first = new Subject();
    second = new Subject();
    resolve = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    TestBed.configureTestingModule({
      providers: [
        provideDialogComponents(),
        { provide: DialogRef, useValue: { close: vi.fn(), signal: new AbortController().signal } },
        { provide: PanelDialogController, useValue: { get threadId() { return activeThreadId(); } } },
        ...[
          NavStateMachineService,
          GroupService,
          SessionStateService,
          DialogService,
          HttpClient,
          TranslocoService,
          ToastService,
          ContactCardShareService,
        ].map((provide) => ({ provide, useValue: {} })),
        {
          provide: MemberProfileRepository,
          useValue: { changed$: EMPTY, queryRosterPage: vi.fn() },
        },
        {
          provide: SessionStateService,
          useValue: {
            account: signal({ userId: 1, account: 'me', namespaceId: 0 }),
          },
        },
        {
          provide: ConversationService,
          useValue: { items, activeThreadId },
        },
        { provide: ProfileNamespaceRepository, useValue: { resolve } },
      ],
    });
    // GroupInfoComponent reads a required threadId input; mount it detached
    // from rendering while still supplying the input binding.
    TestBed.overrideComponent(GroupInfoComponent, { set: { template: '' } });
    fixture = TestBed.createComponent(GroupInfoComponent);
    fixture.componentRef.setInput('threadId', 42);
    component = fixture.componentInstance;
    TestBed.tick();
  });

  it('identifies self before display hydration and excludes self from member actions', () => {
    expect(component.myUserId()).toBe(1);
    expect(component.sessionAccount()).toBe('me');
    vi.spyOn(component, 'myRole').mockReturnValue('OWNER');
    const member = {
      account: 'me',
      namespaceId: 0,
      role: 'MEMBER',
    } as Parameters<GroupInfoComponent['canActOn']>[0];
    expect(component.canActOn(member)).toBe(false);
    expect(component.canActOn({ ...member, namespaceId: 7 })).toBe(true);
  });

  it('resolves the home-view pair and follows domain rebinds and archival', () => {
    expect(resolve).toHaveBeenCalledWith({
      publisherNamespaceId: 0,
      profileNamespaceId: 7,
    });
    expect(component.displayDomain()).toBe('');
    first.next(binding('remote.test'));
    expect(component.displayDomain()).toBe('remote.test');
    first.next(binding('rebound.test', 'ARCHIVED'));
    expect(component.displayDomain()).toBe('7.archive.rebound.test');
    first.next(binding(null));
    expect(component.displayDomain()).toBe('');
    expect(component.groupMeta()).not.toHaveProperty('domain');
  });

  it('clears a previous address on a thread switch and ignores its old stream', () => {
    first.next(binding('remote.test'));
    fixture.componentRef.setInput('threadId', 43);
    TestBed.tick();
    expect(resolve).toHaveBeenLastCalledWith({
      publisherNamespaceId: 0,
      profileNamespaceId: 0,
    });
    expect(component.displayDomain()).toBe('');
    first.next(binding('stale.test'));
    expect(component.displayDomain()).toBe('');
    second.next({ ...binding('home.test'), profileNamespaceId: 0 });
    expect(component.displayDomain()).toBe('home.test');
    fixture.componentRef.setInput('threadId', 44);
    TestBed.tick();
    expect(component.displayDomain()).toBe('');
  });

  it('degrades to account-only display when namespace resolution fails', () => {
    first.next(binding('remote.test'));
    first.error(new Error('unrecoverable'));
    expect(component.displayDomain()).toBe('');
    fixture.componentRef.setInput('threadId', 43);
    TestBed.tick();
    second.next({ ...binding('home.test'), profileNamespaceId: 0 });
    expect(component.displayDomain()).toBe('home.test');
  });
});
