import type { Mock } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import {
  HttpClient,
  provideHttpClient,
  HttpRequest,
  withXhr,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { firstValueFrom, of, Subject, throwError } from 'rxjs';
import { DatabaseRestorationError } from './session/database-restoration-error';
import { SessionSupersededError } from './session/session-identity';
import { UserService } from './user.service';
import { REQUEST_SCOPE, RequestScope } from '../request-context';
import {
  LocalCacheCorruptionError,
  LocalCacheVersionMismatchError,
  WebdbService,
} from './webdb.service';
import {
  ProfileRepository,
  type ResolvedProfile,
} from './profile-store.service';
import { User } from './model';
import { AppStateStorage } from './preference-storage';
import { ThreadSendOutbox } from './thread-send-outbox.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { SessionStateService } from './session-state.service';

/** Match the POST /user/my-profile request regardless of the runtime apiOrigin (empty same-origin in
 *  the browser, absolute under Tauri). */
const isMyProfile = (req: HttpRequest<unknown>): boolean =>
  req.method === 'POST' && req.url.endsWith('/user/my-profile');
/** A minimal my-profile response body; `over` overrides fields under test. */
const profile = (
  over: Partial<User>,
): {
  code: number;
  data: User;
} => ({
  code: 0,
  data: {
    id: 1,
    name: 'A',
    avatar: '',
    bio: '',
    isGroup: false,
    isDeleted: false,
    account: 'alice',
    namespaceId: 0,
    profileRev: 1,
    ...over,
  } as User,
});

describe('UserService federated resolve SSE', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('ignores heartbeats, decodes fragmented progress, and closes on the terminal result', async () => {
    const service = Object.create(UserService.prototype) as UserService;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const text =
          'event: heartbeat\r\ndata: {}\r\n\r\nevent: progress\r\ndata: {"stage":"DISCOVERING"}\r\n\r\nevent: resolved\r\ndata: {"user":{"account":"bob"}}\r\n\r\n';
        for (const character of text)
          controller.enqueue(new TextEncoder().encode(character));
      },
      cancel,
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body)));
    const progress = vi.fn();
    const result = await firstValueFrom(
      service.resolveFederatedUser(
        { account: 'bob', domain: 'peer.example' },
        progress,
      ),
    );
    expect(result.user.account).toBe('bob');
    expect(progress).toHaveBeenCalledExactlyOnceWith('DISCOVERING');
    // Allow attempt cleanup after Observable completion to release the locked reader.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });
});

describe('UserService.localRelationship', () => {
  it.each([
    { namespaceId: 7, state: 'ACTIVE', expected: 'FRIEND' },
    { namespaceId: 8, state: 'ACTIVE', expected: 'NONE' },
    { namespaceId: 7, state: 'READ_ONLY', expected: 'NONE' },
  ])('checks group membership by namespace and account: %j', async (value) => {
    const service = Object.create(UserService.prototype) as UserService;
    Object.assign(service, {
      webdb: {
        getThreads: async () => [
          {
            type: 'GROUP',
            conversationState: value.state,
            account: '!team',
            publisherNamespaceId: value.namespaceId,
          },
        ],
      },
    });
    await expect(
      service.localRelationship({ id: 0, account: '!team', namespaceId: 7 }),
    ).resolves.toBe(value.expected);
  });

  it('matches transient federated users by exact Address across request pages', async () => {
    const service = Object.create(UserService.prototype) as UserService;
    const record = (account: string) => ({
      id: `request:${account}`,
      kind: 'FRIEND',
      author: { account: 'me', namespaceId: 0 },
      receiver: { id: 0, account, namespaceId: 7 },
      direction: 'OUTGOING' as const,
      snapshot: { displayName: account, avatar: null },
      status: 'REQUESTED' as const,
      note: '',
      requestedAt: '2026-01-01T00:00:00Z',
      expiresAt: '2026-01-08T00:00:00Z',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    });
    const queryRelationshipRequests = vi.fn(
      (params: { bucket: 'SENT' | 'RECEIVED'; before?: string }) => {
        const continuation =
          params.bucket === 'SENT' && params.before === undefined;
        return of({
          code: 0,
          message: 'ok',
          data: {
            items:
              params.bucket === 'SENT'
                ? continuation
                  ? [record('someone-else')]
                  : [record('bob')]
                : [],
            hasMore: continuation,
            before: continuation ? 'next-page' : null,
          },
        });
      },
    );
    Object.assign(service, {
      webdb: {
        getThreads: async () => [
          {
            type: 'P2P',
            conversationState: 'ACTIVE',
            peerUser: {
              id: 0,
              account: 'someone-else',
              namespaceId: 7,
            },
          },
        ],
      },
      queryRelationshipRequests,
    });

    await expect(
      service.localRelationship({
        id: 0,
        account: 'bob',
        namespaceId: 7,
      }),
    ).resolves.toBe('OUTGOING_PENDING');
    expect(queryRelationshipRequests).toHaveBeenCalledTimes(2);
  });
});

describe('UserService profile refresh', () => {
  let svc: UserService;
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        UserService,
        {
          provide: ThreadSendOutbox,
          useValue: { restore: vi.fn().mockResolvedValue(undefined) },
        },
        // The constructor effect touches WebdbService (open/close on id change) + ensureProfile writes the
        // self-profile through to BOTH ProfileRepository and WebdbService.putMeta('selfProfile') — all side
        // effects irrelevant to the refresh contract, so stub them. sessionProfile is the real signal under test.
        {
          provide: WebdbService,
          useValue: {
            openForUser: vi
              .fn()
              .mockName('openForUser')
              .mockResolvedValue(undefined),
            openExistingForUser: vi
              .fn()
              .mockName('openExistingForUser')
              .mockResolvedValue(undefined),
            recreateForUser: vi
              .fn()
              .mockName('recreateForUser')
              .mockResolvedValue(undefined),
            closeAndDelete: vi
              .fn()
              .mockName('closeAndDelete')
              .mockResolvedValue(undefined),
            readAccountState: vi
              .fn()
              .mockName('readAccountState')
              .mockResolvedValue(undefined),
            writeSelfProfile: vi
              .fn()
              .mockName('writeSelfProfile')
              .mockResolvedValue(undefined),
            writeComposerDrafts: vi
              .fn()
              .mockName('writeComposerDrafts')
              .mockResolvedValue(undefined),
            advanceIntentRequestRead: vi
              .fn()
              .mockName('advanceIntentRequestRead')
              .mockResolvedValue(undefined),
          },
        },
        {
          provide: ProfileRepository,
          useValue: {
            resolve: vi.fn().mockReturnValue(
              of({
                name: 'A',
                bio: '',
                avatarDigest: null,
                avatarBlob: null,
              }),
            ),
          },
        },
      ],
    });
    svc = TestBed.inject(UserService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('classifies account registration as authentication rather than server metadata', () => {
    const next = vi.fn();
    svc.register({ account: 'alice', password: 'password' }).subscribe(next);
    const request = httpMock.expectOne('/api/v1/user/register');
    expect(request.request.context.get(REQUEST_SCOPE)).toBe(
      RequestScope.Authentication,
    );
    const response = {
      code: 0,
      message: 'ok',
      data: { id: 1, account: 'alice' },
    };
    request.flush(response);
    expect(next).toHaveBeenCalledWith(response);
  });

  it('publishes a revision-zero account without resolving a profile', async () => {
    const result = firstValueFrom(svc.ensureProfile());
    const account = {
      id: 3,
      account: 'qifaai2',
      namespaceId: 0,
      profileRev: 0,
      isGroup: false,
      isDeleted: false,
    };
    httpMock.expectOne(isMyProfile).flush({ code: 0, data: account });
    const expected = { ...account, name: 'qifaai2', bio: '' };
    expect(await result).toEqual(expected);
    expect(svc.sessionProfile()).toEqual(expected);
    expect(TestBed.inject(WebdbService).writeSelfProfile).toHaveBeenCalledWith(
      account,
    );
    expect(TestBed.inject(ProfileRepository).resolve).not.toHaveBeenCalled();
  });

  it('reads admitted identity independently of display resolution', async () => {
    const display = new Subject<ResolvedProfile>();
    vi.mocked(TestBed.inject(ProfileRepository).resolve).mockReturnValue(display);
    const profileReady = firstValueFrom(svc.ensureProfile());
    const account = {
      id: 3,
      account: 'qifaio1',
      namespaceId: 0,
      profileRev: 1,
      isGroup: false,
      isDeleted: false,
    };
    TestBed.inject(SessionStateService).admit({ userId: account.id, account: account.account, namespaceId: account.namespaceId });
    httpMock.expectOne(isMyProfile).flush({ code: 0, data: account });
    expect(TestBed.inject(SessionStateService).account()).toEqual({ userId: 3, account: 'qifaio1', namespaceId: 0 });
    expect(svc.sessionProfile()).toBeUndefined();
    display.next({
      publisherNamespaceId: 0,
      namespaceId: 0,
      account: account.account,
      rev: 1,
      name: 'Me',
      bio: '',
      avatarDigest: null,
      avatarBlob: null,
    });
    expect(await profileReady).toEqual({ ...account, name: 'Me', bio: '' });
    display.complete();
  });

  it('rejects a retained profile request after session invalidation', async () => {
    const retained = svc.ensureProfile();
    TestBed.inject(SessionLifecycleService).invalidateSession();
    await expect(firstValueFrom(retained)).rejects.toBeInstanceOf(SessionSupersededError);
    httpMock.expectNone(isMyProfile);
  });

  it('retries and shares display resolution after a failed profile request', async () => {
    const first = firstValueFrom(svc.ensureProfile());
    const rejected = expect(first).rejects.toThrow('temporarily unavailable');
    httpMock.expectOne(isMyProfile).flush({ code: 1, message: 'temporarily unavailable' });
    await rejected;
    const display = firstValueFrom(svc.ensureProfile());
    const shared = firstValueFrom(svc.ensureProfile());
    httpMock.expectOne(isMyProfile).flush(profile({ profileRev: 0 }));
    expect(await display).toEqual(await shared);
  });

  it('resolves the first published revision after a revision-zero account', async () => {
    const account = {
      id: 3,
      account: 'qifaai2',
      namespaceId: 0,
      profileRev: 0,
      isGroup: false,
      isDeleted: false,
    };
    const initial = firstValueFrom(svc.ensureProfile());
    httpMock.expectOne(isMyProfile).flush({ code: 0, data: account });
    await initial;
    const refreshed = firstValueFrom(svc.ensureProfile({ force: true }));
    httpMock.expectOne(isMyProfile).flush({
      code: 0,
      data: { ...account, profileRev: 1 },
    });
    expect(await refreshed).toMatchObject({ profileRev: 1, name: 'A' });
    expect(
      TestBed.inject(ProfileRepository).resolve,
    ).toHaveBeenCalledExactlyOnceWith({
      publisherNamespaceId: 0,
      lookup: 'ACCOUNT_PROFILE',
      target: { profileNamespaceId: 0, account: 'qifaai2', rev: 1 },
    });
  });

  it('rejects a missing account rather than interpreting it as revision zero', async () => {
    const result = firstValueFrom(svc.ensureProfile());
    const rejected = expect(result).rejects.toThrow('missing self account');
    httpMock.expectOne(isMyProfile).flush({ code: 0, data: null });
    await rejected;
    expect(svc.sessionProfile()).toBeUndefined();
    expect(TestBed.inject(ProfileRepository).resolve).not.toHaveBeenCalled();
  });

  // The force-refresh contract guard. updateSessionProfile() must ALWAYS hit the network — it calls
  // ensureProfile({ force: true }). Before the fix it passed no `force`, so once sessionProfile was
  // populated ensureProfile short-circuited to of(cached): a live change never re-fetched, so the new
  // value never reached sessionProfile (post-edit avatar/name-bio refresh + the PROFILE_REV_UPDATED
  // multi-device refresh suffered the same staleness). The second call here MUST issue a second request
  // and adopt its CHANGED response — only force does that.
  it('updateSessionProfile() forces a re-fetch even when sessionProfile is already set', async () => {
    // First refresh seeds sessionProfile with name = 'A'. The cold POST is subscribed inside
    // updateSessionProfile — expectOne throws until it arrives, and waitFor retries on that throw.
    svc.updateSessionProfile();
    (await vi.waitFor(() => httpMock.expectOne(isMyProfile))).flush(
      profile({ name: 'A' }),
    );
    await vi.waitFor(() => expect(svc.sessionProfile()?.name).toBe('A'));

    vi.mocked(TestBed.inject(ProfileRepository).resolve).mockReturnValue(
      of({
        publisherNamespaceId: 0,
        namespaceId: 0,
        account: 'alice',
        domain: 'local',
        rev: 2,
        name: 'B',
        bio: '',
        avatarDigest: null,
        avatarBlob: null,
      }),
    );
    // Second refresh — sessionProfile is already set. The bug would short-circuit here (no request,
    // stale 'A' stays). The fix issues the request regardless and adopts the new value.
    svc.updateSessionProfile();
    (await vi.waitFor(() => httpMock.expectOne(isMyProfile))).flush(
      profile({ name: 'B' }),
    );
    await vi.waitFor(() => expect(svc.sessionProfile()?.name).toBe('B'));
  });

  it('persists only account facts and derives self display from the runtime profile', async () => {
    const result = firstValueFrom(svc.ensureProfile());
    vi.mocked(TestBed.inject(ProfileRepository).resolve).mockReturnValue(
      of({
        publisherNamespaceId: 0,
        namespaceId: 0,
        account: 'alice',
        domain: 'local',
        rev: 2,
        name: 'Resolved Alice',
        bio: 'Resolved bio',
        avatarDigest:
          'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb',
        avatarBlob: new Blob(['a'], { type: 'image/webp' }),
      }),
    );
    (await vi.waitFor(() => httpMock.expectOne(isMyProfile))).flush(
      profile({ profileRev: 2, avatar: '/uploads/old-path.webp' }),
    );
    const view = await result;
    expect(view).toMatchObject({
      name: 'Resolved Alice',
      bio: 'Resolved bio',
    });
    expect(view).not.toHaveProperty('avatar');
    expect(TestBed.inject(ProfileRepository).resolve).toHaveBeenCalledWith({
      publisherNamespaceId: 0,
      lookup: 'ACCOUNT_PROFILE',
      target: {
        profileNamespaceId: 0,
        account: 'alice',
        rev: 2,
      },
    });
    expect(TestBed.inject(WebdbService).writeSelfProfile).toHaveBeenCalledWith({
      id: 1,
      account: 'alice',
      namespaceId: 0,
      profileRev: 2,
      isGroup: false,
      isDeleted: false,
    });
  });

  // Contrast: ensureProfile() (no force) is the idempotent get-or-load — it DOES short-circuit to the
  // cached sessionProfile on a second call (of(cached), no HTTP). This is precisely the behavior
  // updateSessionProfile must NOT inherit; pinning both keeps the two accessors' contracts explicit
  // so the force cannot be "simplified" back out of the refresh path.
  it('ensureProfile() (no force) short-circuits to the cached profile on the second call', async () => {
    const first = firstValueFrom(svc.ensureProfile());
    (await vi.waitFor(() => httpMock.expectOne(isMyProfile))).flush(
      profile({ name: 'A' }),
    );
    await first;
    expect(svc.sessionProfile()?.name).toBe('A');

    // Second call: sessionProfile is set → returns of(cached) synchronously, NO HTTP request.
    let emitted: ReturnType<UserService['sessionProfile']>;
    svc.ensureProfile().subscribe((u) => (emitted = u));
    expect(emitted?.name).toBe('A'); // served from cache, not the network
    httpMock.expectNone(isMyProfile);
  });

  it('keeps the revoke route but sends only the P2P thread id', async () => {
    const result = firstValueFrom(svc.revokeRelationship({ threadId: 12 }));
    const request = httpMock.expectOne(
      (req) =>
        req.method === 'POST' && req.url.endsWith('/relationship/revoke'),
    );
    expect(request.request.body).toEqual({ threadId: 12 });
    request.flush({ code: 0, message: 'ok', data: { status: 'OK' } });
    expect(await result).toEqual({
      code: 0,
      message: 'ok',
      data: { status: 'OK' },
    });
  });

  it('derives the friend-request badge from the synchronized read watermark', async () => {
    expect(svc.friendReqBadge()).toBe(false);

    svc.applyRelationshipRequestHead({
      requestEndId: '20',
      requestReadId: '0',
    });
    expect(svc.friendReqBadge()).toBe(true);

    svc.sessionId.set(11);
    const marked = svc.markRelationshipRequestsRead('20');
    httpMock
      .expectOne(
        (req) =>
          req.method === 'POST' &&
          req.url.endsWith('/relationship/requests/read') &&
          (req.body as { requestReadId: string }).requestReadId === '20',
      )
      .flush({ code: 0, data: { requestEndId: '20', requestReadId: '20' } });
    await marked;
    expect(svc.friendReqBadge()).toBe(false);

    svc.applyRelationshipRequestHead({
      requestEndId: '21',
      requestReadId: '20',
    });
    expect(svc.friendReqBadge()).toBe(true);
  });

  it('publishes the optimistic read only after it is durable and submits afterwards', async () => {
    svc.applyRelationshipRequestHead({
      requestEndId: '20',
      requestReadId: '0',
    });
    svc.sessionId.set(11);
    const webdbStub = TestBed.inject(WebdbService) as unknown as {
      advanceIntentRequestRead: ReturnType<typeof vi.fn>;
    };
    let persist!: (state: unknown) => void;
    webdbStub.advanceIntentRequestRead.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          persist = resolve;
        }),
    );
    const observed = svc.observeIncomingRequestPage({
      requestEndId: '20',
      requestReadId: '0',
    });
    await Promise.resolve();
    // Not durable yet: no optimistic publication and no server submission.
    expect(svc.friendReqBadge()).toBe(true);
    httpMock.expectNone((req) =>
      req.url.endsWith('/relationship/requests/read'),
    );
    persist({ intentRequestOptimisticReadId: '20' });
    await vi.waitFor(() => expect(svc.friendReqBadge()).toBe(false));
    httpMock
      .expectOne((req) => req.url.endsWith('/relationship/requests/read'))
      .flush({ code: 0, data: { requestEndId: '20', requestReadId: '20' } });
    await observed;
    expect(webdbStub.advanceIntentRequestRead).toHaveBeenCalledWith('20');
  });

  it('retires the optimistic target once a confirmed read covers it', async () => {
    svc.applyRelationshipRequestHead({
      requestEndId: '20',
      requestReadId: '0',
    });
    const webdbStub = TestBed.inject(WebdbService) as unknown as {
      advanceIntentRequestRead: ReturnType<typeof vi.fn>;
    };
    webdbStub.advanceIntentRequestRead.mockResolvedValueOnce({
      intentRequestOptimisticReadId: '20',
    });
    svc.sessionId.set(11);
    const observed = svc.observeIncomingRequestPage({
      requestEndId: '20',
      requestReadId: '0',
    });
    await vi.waitFor(() => expect(svc.friendReqBadge()).toBe(false));
    // A partial confirmation below the optimistic target keeps the badge suppressed.
    httpMock
      .expectOne((req) => req.url.endsWith('/relationship/requests/read'))
      .flush({ code: 0, data: { requestEndId: '20', requestReadId: '19' } });
    await observed;
    expect(svc.friendReqBadge()).toBe(false);
    // A confirmed read covering the target retires it: newer end shows again.
    svc.applyRelationshipRequestHead({
      requestEndId: '21',
      requestReadId: '20',
    });
    expect(svc.friendReqBadge()).toBe(true);
  });
});

describe('UserService session lifecycle (establishSession / restoreWebdb / resetSessionState)', () => {
  let svc: UserService;
  let httpMock: HttpTestingController;
  let webdb: {
    openForUser: Mock;
    openExistingForUser: Mock;
    recreateForUser: Mock;
    closeAndDelete: Mock;
    readAccountState: Mock;
    recreateSessionCache: Mock;
    writeSelfProfile: Mock;
    writeComposerDrafts: Mock;
    advanceIntentRequestRead: Mock;
  };

  function accountStateBase() {
    return {
      selfProfile: null,
      selfIdentity: null,
      composerDrafts: [],
      threadFeedCursor: null,
      stateFeedId: null,
      stateFeedFullThrough: null,
      profileNamespaceChangeEndId: null,
      intentRequestEndId: null,
      intentRequestReadId: null,
      intentRequestOptimisticReadId: null,
    };
  }

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        UserService,
        {
          provide: ThreadSendOutbox,
          useValue: { restore: vi.fn().mockResolvedValue(undefined) },
        },
        {
          provide: WebdbService,
          useValue: {
            openForUser: vi
              .fn()
              .mockName('openForUser')
              .mockResolvedValue(undefined),
            openExistingForUser: vi
              .fn()
              .mockName('openExistingForUser')
              .mockResolvedValue(undefined),
            recreateForUser: vi
              .fn()
              .mockName('recreateForUser')
              .mockResolvedValue(undefined),
            closeAndDelete: vi
              .fn()
              .mockName('closeAndDelete')
              .mockResolvedValue(undefined),
            readAccountState: vi
              .fn()
              .mockName('readAccountState')
              .mockResolvedValue({
                selfProfile: {
                  id: 1,
                  profileRev: 0,
                  isGroup: false,
                  account: 'me',
                  namespaceId: 0,
                  isDeleted: false,
                },
                selfIdentity: null,
                composerDrafts: [],
                threadFeedCursor: null,
                stateFeedId: null,
                stateFeedFullThrough: null,
                profileNamespaceChangeEndId: null,
                intentRequestEndId: null,
                intentRequestReadId: null,
                intentRequestOptimisticReadId: null,
              }),
            writeSelfProfile: vi
              .fn()
              .mockName('writeSelfProfile')
              .mockResolvedValue(undefined),
            writeComposerDrafts: vi
              .fn()
              .mockName('writeComposerDrafts')
              .mockResolvedValue(undefined),
            advanceIntentRequestRead: vi
              .fn()
              .mockName('advanceIntentRequestRead')
              .mockResolvedValue(undefined),
          },
        },
        {
          provide: ProfileRepository,
          useValue: {
            resolve: vi.fn().mockReturnValue(
              of({
                name: 'A',
                bio: '',
                avatarDigest: null,
                avatarBlob: null,
              }),
            ),
          },
        },
      ],
    });
    svc = TestBed.inject(UserService);
    httpMock = TestBed.inject(HttpTestingController);
    webdb = TestBed.inject(WebdbService) as unknown as typeof webdb;
    webdb.recreateSessionCache = vi.fn().mockResolvedValue(undefined);
    TestBed.inject(SessionStateService).admit({ userId: 1, account: 'me', namespaceId: 0 });
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('establishSession binds the session cache to the HELLO user and session IDs', async () => {
    await svc.establishSession(1, 0, 11);
    expect(svc.sessionId()).toBe(11);
    expect(webdb.openExistingForUser).not.toHaveBeenCalled();
    expect(svc.sessionUserId()).toBe(1);
  });

  it('loads and caches a fresh revision-zero account after HELLO without resolving a profile', async () => {
    webdb.readAccountState.mockResolvedValue(accountStateBase());
    TestBed.inject(SessionStateService).admit({ userId: 3, account: 'qifaai2', namespaceId: 0 });
    await svc.establishSession(3, 0, 13);
    const account = {
      id: 3,
      account: 'qifaai2',
      namespaceId: 0,
      profileRev: 0,
      isGroup: false,
      isDeleted: false,
    };
    (await vi.waitFor(() => httpMock.expectOne(isMyProfile))).flush({
      code: 0,
      data: account,
    });
    const expected = { ...account, name: 'qifaai2', bio: '' };
    await vi.waitFor(() => expect(svc.sessionProfile()).toEqual(expected));
    expect(webdb.writeSelfProfile).toHaveBeenCalledWith(account);
    expect(TestBed.inject(ProfileRepository).resolve).not.toHaveBeenCalled();

    svc.resetSessionState();
    webdb.readAccountState.mockResolvedValue({
      ...accountStateBase(),
      selfProfile: account,
    });
    await svc.establishSession(3, 0, 14);
    await vi.waitFor(() => expect(svc.sessionProfile()).toEqual(expected));
    httpMock.expectNone(isMyProfile);
    expect(TestBed.inject(ProfileRepository).resolve).not.toHaveBeenCalled();
  });

  it('exposes cached account identity when HELLO returns while display hydration is pending', async () => {
    const account = profile({ account: 'qifaio1', profileRev: 1 }).data;
    webdb.readAccountState.mockResolvedValue({
      ...accountStateBase(),
      selfProfile: account,
    });
    const display = new Subject<ResolvedProfile>();
    vi.mocked(TestBed.inject(ProfileRepository).resolve).mockReturnValue(display);
    await svc.establishSession(1, 1, 11);
    expect(TestBed.inject(SessionStateService).account()).toEqual({ userId: 1, account: 'me', namespaceId: 0 });
    expect(svc.sessionProfile()).toBeUndefined();
    TestBed.inject(SessionLifecycleService).invalidateSession();
    display.next({
      publisherNamespaceId: 0,
      namespaceId: 0,
      account: account.account,
      rev: 1,
      name: 'Me',
      bio: '',
      avatarDigest: null,
      avatarBlob: null,
    });
    display.complete();
    expect(svc.sessionProfile()).toBeUndefined();
  });

  it('establishes a session without scheduling any local request garbage collection', async () => {
    await svc.establishSession(1, 0, 11);
    expect(svc.sessionId()).toBe(11);
  });

  it('restores the synchronized request head from the account state', async () => {
    webdb.readAccountState.mockImplementation(async () => ({
      selfProfile: {
        id: 1,
        profileRev: 0,
        name: 'A',
        avatar: '',
        bio: '',
        isGroup: false,
        account: 'me',
        namespaceId: 0,
        isDeleted: false,
      },
      selfIdentity: null,
      composerDrafts: [],
      threadFeedCursor: null,
      stateFeedId: null,
      stateFeedFullThrough: null,
      profileNamespaceChangeEndId: null,
      intentRequestEndId: '12',
      intentRequestReadId: '9',
      intentRequestOptimisticReadId: null,
    }));

    await svc.establishSession(1, 0, 11);

    expect(svc.relationshipRequestHead()).toEqual({
      requestEndId: '12',
      requestReadId: '9',
    });
    expect(svc.friendReqBadge()).toBe(true);
  });

  it('seeds the optimistic read watermark from durable state on HELLO establish', async () => {
    webdb.readAccountState.mockResolvedValueOnce({
      ...accountStateBase(),
      intentRequestEndId: '12',
      intentRequestReadId: '9',
      intentRequestOptimisticReadId: '12',
    });

    await svc.establishSession(1, 0, 11);

    expect(svc.friendReqBadge()).toBe(false);
    // Seeding a target beyond the confirmed read also resubmits it durably.
    httpMock
      .expectOne((req) => req.url.endsWith('/relationship/requests/read'))
      .flush({ code: 0, data: { requestEndId: '12', requestReadId: '12' } });
    await vi.waitFor(() => expect(svc.friendReqBadge()).toBe(false));
  });

  it('resubmits a durable unconfirmed read target once the session establishes', async () => {
    webdb.readAccountState.mockResolvedValueOnce({
      ...accountStateBase(),
      intentRequestEndId: '12',
      intentRequestReadId: '9',
      intentRequestOptimisticReadId: '12',
    });

    await svc.establishSession(1, 0, 11);

    const request = httpMock.expectOne((req) =>
      req.url.endsWith('/relationship/requests/read'),
    );
    expect(
      (request.request.body as { requestReadId: string }).requestReadId,
    ).toBe('12');
    request.flush({
      code: 0,
      data: { requestEndId: '12', requestReadId: '12' },
    });
    await vi.waitFor(() => expect(svc.friendReqBadge()).toBe(false));
  });

  it('does not resubmit when the durable target is already confirmed', async () => {
    webdb.readAccountState.mockResolvedValueOnce({
      ...accountStateBase(),
      intentRequestEndId: '12',
      intentRequestReadId: '12',
      intentRequestOptimisticReadId: null,
    });

    await svc.establishSession(1, 0, 11);

    httpMock.expectNone((req) =>
      req.url.endsWith('/relationship/requests/read'),
    );
  });

  it('establishSession is idempotent for the same user on reconnect', async () => {
    await svc.establishSession(1, 0, 11);
    webdb.openExistingForUser.mockClear();
    await svc.establishSession(1, 0, 12);
    expect(svc.sessionId()).toBe(12);
    expect(webdb.openExistingForUser).not.toHaveBeenCalled();
    expect(svc.sessionUserId()).toBe(1);
  });

  it('rejects HELLO for another account without touching storage', async () => {
    await expect(svc.establishSession(2, 0, 12)).rejects.toThrow('HELLO does not match');
    expect(webdb.closeAndDelete).not.toHaveBeenCalled();
    expect(webdb.openExistingForUser).not.toHaveBeenCalled();
  });

  it('resetSessionState clears in-memory identity and announces completion without deleting the cache', async () => {
    await svc.establishSession(1, 0, 11);
    await vi.waitFor(() => expect(svc.sessionProfile()).toBeDefined());
    svc.seedStateFeedCursor(7);
    svc.applyRelationshipRequestHead({
      requestEndId: '12',
      requestReadId: '9',
    });
    const ended = vi.fn();
    const subscription = TestBed.inject(
      SessionLifecycleService,
    ).ended$.subscribe(ended);
    webdb.closeAndDelete.mockClear();

    svc.resetSessionState();

    expect(svc.sessionId()).toBeNull();
    expect(svc.sessionUserId()).toBeNull();
    expect(svc.sessionProfile()).toBeUndefined();
    expect(svc.stateFeedCursor()).toBeUndefined();
    expect(svc.relationshipRequestHead()).toBeUndefined();
    expect(svc.friendReqBadge()).toBe(false);
    expect(webdb.closeAndDelete).not.toHaveBeenCalled();
    expect(ended).toHaveBeenCalledOnce();
    subscription.unsubscribe();
  });

  it('binds account storage before admission even without cached self display', async () => {
    TestBed.inject(SessionStateService).clear();
    webdb.readAccountState.mockResolvedValue(accountStateBase());
    await svc.restoreWebdb(new AbortController().signal, { userId: 7, account: 'alice', namespaceId: 0 });
    expect(webdb.openExistingForUser).toHaveBeenCalledExactlyOnceWith('7');
    expect(TestBed.inject(ThreadSendOutbox).restore).toHaveBeenCalledOnce();
    expect(TestBed.inject(SessionStateService).loggedIn()).toBe(false);
    expect(svc.sessionProfile()).toBeUndefined();
    httpMock.expectNone(isMyProfile);
  });

  it('does not reopen account storage when HELLO arrives', async () => {
    await svc.restoreWebdb(new AbortController().signal, { userId: 1, account: 'me', namespaceId: 0 });
    await svc.establishSession(1, 0, 11);
    expect(webdb.openExistingForUser).toHaveBeenCalledExactlyOnceWith('1');
    expect(webdb.closeAndDelete).not.toHaveBeenCalled();
  });

  it('rejects stale pre-admission work without publishing or deleting data', async () => {
    let finish!: () => void;
    webdb.openExistingForUser.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    const controller = new AbortController();
    const pending = svc.restoreWebdb(controller.signal, { userId: 1, account: 'me', namespaceId: 0 });
    const rejected = expect(pending).rejects.toBeInstanceOf(SessionSupersededError);
    controller.abort();
    finish();
    await rejected;
    expect(TestBed.inject(ThreadSendOutbox).restore).not.toHaveBeenCalled();
    expect(webdb.closeAndDelete).not.toHaveBeenCalled();
  });

  it('preserves data when pre-admission storage fails', async () => {
    const failure = new Error('storage unavailable');
    webdb.openExistingForUser.mockRejectedValueOnce(failure);
    await expect(svc.restoreWebdb(new AbortController().signal, { userId: 1, account: 'me', namespaceId: 0 })).rejects.toBe(failure);
    expect(webdb.recreateForUser).not.toHaveBeenCalled();
    expect(webdb.closeAndDelete).not.toHaveBeenCalled();
  });
});
