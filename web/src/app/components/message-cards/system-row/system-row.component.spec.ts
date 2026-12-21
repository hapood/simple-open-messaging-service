import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  provideTransloco,
  provideTranslocoTranspiler,
} from '@jsverse/transloco';
import { of, Subject } from 'rxjs';
import {
  createGroupConversation,
  createP2PConversation,
  displayUserAccount,
  type ConversationItem,
} from '../../../services/model';
import { vi } from 'vitest';
import { CspSafeIcuTranspiler } from '../../../i18n/csp-safe-icu.transpiler';
import { InlineTranslocoLoader } from '../../../i18n/transloco.loader';
import { LanguageService } from '../../../services/language.service';
import { MemberProfileRepository } from '../../../services/member-profile-store.service';
import { ProfileRepository } from '../../../services/profile-store.service';
import { ProfileNamespaceRepository } from '../../../services/profile-namespace-store.service';
import { ClientStorage } from '../../../services/client-storage';
import { ConversationListService } from '../../../services/conversation-list.service';
import { SessionStateService } from '../../../services/session-state.service';
import type { SystemMessageItem } from '../chat-item';
import { SystemRowComponent } from './system-row.component';

describe('SystemRowComponent', () => {
  const me = {
    account: 'me',
    publisherNamespaceId: 0,
    profileNamespaceId: 0,
    profileRev: 0,
  };
  const alice = {
    account: 'alice',
    publisherNamespaceId: 12,
    profileNamespaceId: 0,
    profileRev: 0,
  };
  const participants: [typeof me, typeof alice] = [me, alice];
  const getProfile = vi.fn();
  const resolveProfile = vi.fn();
  const correctSystemMessageProfile = vi.fn();
  const conversations = signal<ConversationItem[]>([]);
  const memberChanges = new Subject<readonly number[]>();
  let language: LanguageService;
  const data = (
    body: unknown,
    extra: Partial<SystemMessageItem> = {},
  ): SystemMessageItem => ({
    type: 'system',
    contentType: 'SYSTEM',
    msgId: 1,
    threadId: 42,
    isSelf: false,
    name: '',
    text: JSON.stringify(body),
    time: '09:30',
    images: null,
    file: null,
    createdAtMs: 1000,
    ...extra,
  });
  const render = (body: unknown, extra: Partial<SystemMessageItem> = {}) => {
    const fixture = TestBed.createComponent(SystemRowComponent);
    fixture.componentRef.setInput('data', data(body, extra));
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();
    return fixture;
  };
  beforeEach(() => {
    getProfile.mockReset().mockResolvedValue(undefined);
    resolveProfile.mockReset().mockReturnValue(
      of({
        account: 'alice',
        publisherNamespaceId: 12,
        namespaceId: 0,
        rev: 3,
        name: '',
      }),
    );
    correctSystemMessageProfile.mockReset().mockResolvedValue(true);
    conversations.set([]);
    TestBed.configureTestingModule({
      imports: [SystemRowComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: SessionStateService,
          useValue: {
            account: signal({
              account: 'me',
              namespaceId: 0,
              profileRev: 0,
            }),
          },
        },
        {
          provide: ProfileRepository,
          useValue: { getProfile, resolve: resolveProfile },
        },
        { provide: ClientStorage, useValue: { correctSystemMessageProfile } },
        {
          provide: ProfileNamespaceRepository,
          useValue: {
            resolve: vi.fn(
              ({
                publisherNamespaceId,
                profileNamespaceId,
              }: {
                publisherNamespaceId: number;
                profileNamespaceId: number;
              }) =>
                of({
                  publisherNamespaceId,
                  profileNamespaceId,
                  domain:
                    publisherNamespaceId === 0 && profileNamespaceId === 0
                      ? null
                      : 'peer.test',
                  status: 'ACTIVE',
                }),
            ),
          },
        },
        {
          provide: ConversationListService,
          useValue: { items: conversations },
        },
        {
          provide: MemberProfileRepository,
          useValue: {
            changed$: memberChanges,
          },
        },
        provideTransloco({
          config: {
            availableLangs: ['en', 'zh-CN'],
            defaultLang: 'en',
            reRenderOnLangChange: true,
          },
          loader: InlineTranslocoLoader,
        }),
        provideTranslocoTranspiler(CspSafeIcuTranspiler),
      ],
    });
    language = TestBed.inject(LanguageService);
    language.setLang('zh-CN');
    TestBed.flushEffects();
  });

  it.each([
    [{ type: 'GROUP_CREATED', creator: me }, 'me 创建了群聊'],
    [
      { type: 'GROUP_JOINED', members: [alice], totalCount: 1 },
      'alice@peer.test 加入了群聊',
    ],
    [{ type: 'GROUP_LEFT', members: [me], totalCount: 1 }, '你已不在该群聊中'],
    [{ type: 'GROUP_DISSOLVED' }, '群聊已解散'],
    [
      {
        type: 'GROUP_ADMIN_GRANTED',
        member: {
          account: 'bob',
          publisherNamespaceId: 0,
          profileNamespaceId: 0,
          profileRev: 0,
        },
      },
      'bob 已成为管理员',
    ],
    [
      { type: 'GROUP_ADMIN_REVOKED', member: alice },
      'alice@peer.test 已不再是管理员',
    ],
    [
      { type: 'GROUP_OWNER_TRANSFERRED', previousOwner: me, newOwner: alice },
      'alice@peer.test 已成为群主',
    ],
    [
      {
        type: 'FRIEND_REMOVED',
        initiator: {
          account: '$system',
          publisherNamespaceId: 0,
          profileNamespaceId: 0,
          profileRev: 0,
        },
        participants,
      },
      '好友关系已解除',
    ],
    [
      { type: 'FRIEND_REMOVED', initiator: alice, participants },
      'alice@peer.test 已解除与你的好友关系',
    ],
  ])('renders event-specific participants: %j', (body, expected) => {
    expect(render(body).nativeElement.textContent).toContain(expected);
  });

  it.each(['GROUP_JOINED', 'GROUP_LEFT'] as const)(
    'renders bounded batch names and the remaining count for %s',
    (type) => {
      const fixture = render({
        type,
        members: [me, { ...me, account: 'bob' }],
        totalCount: 7,
      });
      const host = fixture.nativeElement as HTMLElement;
      expect(host.querySelector('.system-names')?.textContent).toBe('me、bob');
      expect(host.textContent).toContain('等 7 人');
      expect(host.textContent).toContain(
        type === 'GROUP_JOINED' ? '加入了群聊' : '已离开群聊',
      );
      language.setLang('en');
      TestBed.flushEffects();
      fixture.detectChanges();
      expect(host.textContent).toContain('and 5 others');
      expect(host.textContent).toContain(
        type === 'GROUP_JOINED'
          ? 'joined the group'
          : 'is no longer in the group',
      );
      expect(
        getComputedStyle(host.querySelector('.system-suffix')!).flexShrink,
      ).toBe('0');
    },
  );

  it.each([
    ['USER_RETRACTION', '消息已撤回', 'Message retracted'],
    [
      'MODERATION_REMOVAL',
      '消息已被管理员删除',
      'Message removed by administrator',
    ],
  ] as const)(
    'renders an anonymous deletion slot: %s',
    (deletionType, expected, english) => {
      // Even stale display inputs must not reveal a sender, event participant, or time.
      const fixture = render(
        { type: 'GROUP_CREATED', creator: alice },
        {
          name: 'Alice',
          deletionType,
        },
      );
      const host = fixture.nativeElement as HTMLElement;
      expect(host.textContent?.trim()).toBe(expected);
      expect(host.querySelector('time')).toBeNull();
      expect(host.querySelector('app-msg-date-row')).toBeNull();
      expect(host.querySelector('app-user-avatar')).toBeNull();
      expect(resolveProfile).not.toHaveBeenCalled();
      expect(
        TestBed.inject(ProfileNamespaceRepository).resolve,
      ).not.toHaveBeenCalled();
      const style = getComputedStyle(host.querySelector('.system-message')!);
      expect(style.textAlign).toBe('center');
      expect(style.lineHeight).toBe('18px');
      language.setLang('en');
      TestBed.flushEffects();
      fixture.detectChanges();
      expect(host.textContent?.trim()).toBe(english);
    },
  );

  it.each([
    [me, '你已解除与 Alice Profile 的好友关系'],
    [alice, 'Alice Profile 已解除与你的好友关系'],
  ])(
    'derives friendship perspective from initiator: %j',
    async (initiator, expected) => {
      const profiledPeer = { ...alice, profileRev: 3 };
      resolveProfile.mockReturnValue(
        of({
          account: 'alice',
          publisherNamespaceId: 12,
          namespaceId: 0,
          rev: 3,
          name: 'Alice Profile',
        }),
      );
      const fixture = render({
        type: 'FRIEND_REMOVED',
        initiator,
        participants: [me, profiledPeer],
      });
      await vi.waitFor(() =>
        expect(fixture.nativeElement.textContent).toContain('Alice Profile'),
      );
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain(expected);
      expect(resolveProfile).toHaveBeenCalledExactlyOnceWith({
        evidence: null,
        demand: {
          publisherNamespaceId: 12,
          lookup: 'ACCOUNT_PROFILE',
          target: { profileNamespaceId: 0, account: 'alice', rev: 3 },
        },
      });
    },
  );

  it('uses a federated address when the peer profile is unavailable', () => {
    const fixture = render({
      type: 'FRIEND_REMOVED',
      initiator: me,
      participants,
    });
    expect(fixture.nativeElement.textContent).toContain('alice@peer.test');
  });

  it('rereads the event revision from the local profile cache when it changes', async () => {
    resolveProfile
      .mockReturnValueOnce(
        of({
          account: 'alice',
          publisherNamespaceId: 12,
          namespaceId: 0,
          rev: 3,
          name: '',
        }),
      )
      .mockReturnValue(
        of({
          account: 'alice',
          publisherNamespaceId: 12,
          namespaceId: 0,
          rev: 3,
          name: 'Alice Profile',
        }),
      );
    const fixture = render(
      {
        type: 'GROUP_JOINED',
        members: [{ ...alice, profileRev: 3 }],
        totalCount: 1,
      },
      { isGroupConversation: true },
    );
    expect(fixture.nativeElement.textContent).toContain(
      'Alice Profile 加入了群聊',
    );
    memberChanges.next([42]);
    await vi.waitFor(() =>
      expect(fixture.nativeElement.textContent).toContain(
        'Alice Profile 加入了群聊',
      ),
    );
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Alice Profile 加入了群聊',
    );
    language.setLang('en');
    TestBed.flushEffects();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Alice Profile joined the group',
    );
    fixture.componentRef.setInput(
      'data',
      data({ type: 'GROUP_LEFT', members: [me], totalCount: 1 }),
    );
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Alice Profile');
  });

  it("uses only this system row's cached profile key and persists its drift", async () => {
    const participant = { ...alice, profileRev: 3 };
    getProfile.mockResolvedValue({ name: 'Alice before' });
    resolveProfile.mockReturnValue(
      of({
        name: 'Alice after',
        account: alice.account,
        namespaceId: 0,
        rev: 4,
      }),
    );
    const fixture = render(
      { type: 'GROUP_JOINED', members: [participant], totalCount: 1 },
      { isGroupConversation: true },
    );
    await vi.waitFor(() =>
      expect(correctSystemMessageProfile).toHaveBeenCalledWith(
        42,
        1,
        'alice',
        12,
        0,
        4,
      ),
    );
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Alice after 加入了群聊',
    );
  });

  it("tracks the caller's P2P remark for a cached group participant", async () => {
    resolveProfile.mockReturnValue(
      of({
        account: 'alice',
        publisherNamespaceId: 12,
        namespaceId: 0,
        rev: 4,
        name: 'Alice cached',
      }),
    );
    const participant = {
      ...alice,
      publisherNamespaceId: 0,
      profileNamespaceId: 12,
      profileRev: 3,
    };
    const thread = createP2PConversation({
      threadId: 7,
      account: participant.account,
      publisherNamespaceId: participant.profileNamespaceId,
      profileRev: participant.profileRev,
      alias: 'My remark',
    });
    conversations.set([thread]);
    const fixture = render(
      { type: 'GROUP_LEFT', members: [participant], totalCount: 1 },
      { isGroupConversation: true },
    );
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('My remark');
    conversations.set([{ ...thread, alias: null }]);
    await vi.waitFor(() =>
      expect(fixture.nativeElement.textContent).toContain('Alice cached'),
    );
    fixture.detectChanges();
  });

  it('resolves group system participants in the group publisher profile namespace', async () => {
    const group = createGroupConversation({
      threadId: 42,
      account: '!group',
      publisherNamespaceId: 7,
      profileRev: 0,
      profile: { name: 'Group', bio: '', avatarDigest: null },
    });
    conversations.set([group]);
    resolveProfile.mockReturnValue(
      of({
        account: 'alice',
        publisherNamespaceId: 7,
        namespaceId: 0,
        rev: 3,
        name: 'Alice from group publisher',
      }),
    );
    const fixture = render(
      {
        type: 'GROUP_JOINED',
        members: [
          {
            account: 'alice',
            publisherNamespaceId: 7,
            profileNamespaceId: 0,
            profileRev: 3,
          },
        ],
        totalCount: 1,
      },
      { isGroupConversation: true },
    );
    await vi.waitFor(() =>
      expect(fixture.nativeElement.textContent).toContain(
        'Alice from group publisher 加入了群聊',
      ),
    );
    expect(resolveProfile).toHaveBeenCalledWith({
      evidence: null,
      demand: {
        publisherNamespaceId: 7,
        lookup: 'GROUP_MEMBER_PROFILE',
        target: { profileNamespaceId: 0, account: 'alice', rev: 3 },
        groupAccount: '!group',
      },
    });
    expect(
      TestBed.inject(ProfileNamespaceRepository).resolve,
    ).toHaveBeenCalledWith({
      publisherNamespaceId: 7,
      profileNamespaceId: 0,
    });
  });

  it('reads a departed member from its own cached revision without requesting evidence', async () => {
    resolveProfile.mockReturnValue(
      of({
        account: 'alice',
        publisherNamespaceId: 12,
        namespaceId: 0,
        rev: 4,
        name: 'Alice cached',
      }),
    );
    const fixture = render(
      {
        type: 'GROUP_LEFT',
        members: [{ ...alice, profileRev: 3 }],
        totalCount: 1,
      },
      {
        isGroupConversation: true,
        localSystemProfileRevs: { '[12,0,"alice"]': 4 },
      },
    );
    await vi.waitFor(() =>
      expect(resolveProfile).toHaveBeenCalledWith({
        evidence: null,
        demand: {
          publisherNamespaceId: 12,
          lookup: 'ACCOUNT_PROFILE',
          target: {
            profileNamespaceId: 0,
            account: 'alice',
            rev: 4,
          },
        },
      }),
    );
    fixture.detectChanges();
    expect(resolveProfile).toHaveBeenCalled();
  });

  it('reads the creator profile at the event revision', async () => {
    resolveProfile.mockReturnValue(
      of({
        account: 'alice',
        publisherNamespaceId: 12,
        namespaceId: 0,
        rev: 3,
        name: 'Alice Profile',
      }),
    );
    const fixture = render(
      { type: 'GROUP_CREATED', creator: { ...alice, profileRev: 3 } },
      { isGroupConversation: true },
    );
    await vi.waitFor(() =>
      expect(resolveProfile).toHaveBeenCalledWith({
        evidence: null,
        demand: {
          publisherNamespaceId: 12,
          lookup: 'ACCOUNT_PROFILE',
          target: {
            profileNamespaceId: 0,
            account: 'alice',
            rev: 3,
          },
        },
      }),
    );
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Alice Profile 创建了群聊',
    );
  });

  it.each([
    { type: 'GROUP_JOINED', subject: alice, actor: me },
    { type: 'FRIEND_REMOVED', reason: 'USER_REQUEST' },
    null,
  ])('rejects old or incomplete event content: %j', (body) => {
    expect(render(body).nativeElement.textContent).toContain('会话已更新');
  });

  it('derives call direction from the caller independently of the system sender', () => {
    language.setLang('en');
    TestBed.flushEffects();
    const fixture = render({
      type: 'CALL_ENDED',
      callId: '550e8400-e29b-41d4-a716-446655440000',
      caller: { ...me, profileRev: 0 },
      callee: {
        ...alice,
        publisherNamespaceId: 7,
        profileNamespaceId: 0,
        profileRev: 0,
      },
      mediaType: 'VIDEO',
      outcome: 'completed',
      initiatedAt: 1000,
      connectedAt: 2000,
      endedAt: 67000,
    });
    expect(fixture.nativeElement.textContent).toContain('Outgoing call');
    expect(fixture.nativeElement.textContent).toContain('1:05');
  });

  it('resolves every batch member with alias, profile name, domain, or @nsid fallback', async () => {
    const nsResolve = TestBed.inject(ProfileNamespaceRepository)
      .resolve as ReturnType<typeof vi.fn>;
    nsResolve.mockImplementation(
      ({
        publisherNamespaceId,
        profileNamespaceId,
      }: {
        publisherNamespaceId: number;
        profileNamespaceId: number;
      }) =>
        of({
          publisherNamespaceId,
          profileNamespaceId,
          domain: profileNamespaceId === 8 ? 'remote.test' : null,
          status: 'ACTIVE',
        }),
    );
    resolveProfile.mockImplementation((input: unknown) => {
      const demand = (
        input as { demand?: { target?: { account?: string; profileNamespaceId?: number; rev?: number } } }
      ).demand ?? (input as { target?: { account?: string; profileNamespaceId?: number; rev?: number } });
      if (demand.target?.account === 'bob') {
        return of({
          account: 'bob',
          publisherNamespaceId: 0,
          namespaceId: 5,
          rev: 2,
          name: 'Bob Profile',
        });
      }
      return of({
        account: demand.target?.account ?? '',
        publisherNamespaceId: 0,
        namespaceId: demand.target?.profileNamespaceId ?? 0,
        rev: demand.target?.rev ?? 0,
        name: '',
      });
    });
    conversations.set([
      createP2PConversation({
        threadId: 9,
        account: 'aliased',
        publisherNamespaceId: 4,
        profileRev: 1,
        alias: 'My Remark',
      }),
    ]);

    const fixture = render(
      {
        type: 'GROUP_JOINED',
        members: [
          {
            account: 'aliased',
            publisherNamespaceId: 0,
            profileNamespaceId: 4,
            profileRev: 0,
          },
          {
            account: 'bob',
            publisherNamespaceId: 0,
            profileNamespaceId: 5,
            profileRev: 2,
          },
          {
            account: 'carol',
            publisherNamespaceId: 0,
            profileNamespaceId: 8,
            profileRev: 0,
          },
          {
            account: 'dave',
            publisherNamespaceId: 0,
            profileNamespaceId: 9,
            profileRev: 0,
          },
        ],
        totalCount: 4,
      },
      { isGroupConversation: true },
    );

    await vi.waitFor(() =>
      expect(
        fixture.nativeElement.querySelector('.system-names')?.textContent,
      ).toBe('My Remark、Bob Profile、carol@remote.test、dave@9'),
    );
  });

  it('falls back to account@nsid for single-user friend events when domain is unavailable', () => {
    const nsResolve = TestBed.inject(ProfileNamespaceRepository)
      .resolve as ReturnType<typeof vi.fn>;
    nsResolve.mockReturnValue(
      of({
        publisherNamespaceId: 12,
        profileNamespaceId: 0,
        domain: null,
        status: 'ACTIVE',
      }),
    );
    const fixture = render({
      type: 'FRIEND_REMOVED',
      initiator: me,
      participants,
    });
    expect(fixture.nativeElement.textContent).toContain('alice@12');
    expect(
      displayUserAccount({ account: 'alice', namespaceId: 12, domain: null }),
    ).toBe('alice@12');
    expect(
      displayUserAccount({
        account: 'alice',
        namespaceId: 12,
        domain: 'peer.test',
      }),
    ).toBe('alice@peer.test');
    expect(
      displayUserAccount({ account: 'me', namespaceId: 0, domain: null }),
    ).toBe('me');
  });
});
