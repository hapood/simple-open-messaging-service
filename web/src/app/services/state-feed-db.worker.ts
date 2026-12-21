/// <reference lib="webworker" />
import { LoginConnection } from './session/login-connection';
import { WorkerShortJsonTransport } from './worker-short-json-transport';
import { BrowserClientStorage } from './browser-client-storage';
import { BusinessCode } from './biz-code';
import { TrailingSingleFlight } from '../../../../shared/trailing-single-flight';
import { syncGroupMetaPage } from './group-meta-sync';
import { syncTombstonePage } from './tombstone-sync';
import { ThreadResourceScheduler } from './thread-resource-scheduler';
import { BrowserPreferenceStorage } from './preference-storage';
import {
  restoreSessionCacheDescriptor,
  type SessionCacheDescriptor,
} from './session/session-identity';
import { apiPrefix } from './constants';
import {
  type ProfileDemand,
  type ProfileKey,
} from '../../../../shared/profile-demand';

const storage = new BrowserClientStorage(() => null);
const preferences = new BrowserPreferenceStorage();
// The dedicated worker is the transport owner; terminating it ends all work.
// Do not share this lane with the main thread or the long-lived SSE connection.
const shortJson = new WorkerShortJsonTransport();

storage.messageDbCommitted$.subscribe((event) => {
  postMessage({ type: 'message-db-committed', ...event });
  resourceScheduler.wakeTomb(event.threadId);
});

// API endpoints are worker-local configuration, not per-event payload. Same-origin
// relative paths work in the worker scope; the dev proxy / Tauri backend match them.
const URLS = {
  groupMeta: `${apiPrefix()}/user/group-meta`,
  tombstone: `${apiPrefix()}/deleted-messages/query`,
  profileResolution: `${apiPrefix()}/user/profile-resolution`,
} as const;

// Forward committed snapshots, including immediate HTTP READY responses.
storage.profileWake$.subscribe((wake) =>
  postMessage({ type: 'profile-wake', wake }),
);
let openedUserId: string | null = null;
// A worker is assigned once. It can never be rebound to a successor session.
let workerLogin: LoginConnection | undefined;
let storageLifecycle = Promise.resolve();
let activeStorageUsers = 0;
const idleWaiters: Array<() => void> = [];

const resourceScheduler = new ThreadResourceScheduler({
  runTombPage: async (threadId) => {
    const userId = openedUserId;
    if (!userId) return { status: 'DONE' };
    return withUserStorage(userId, async () => {
      const heads = await storage.getThreadResourceHeads();
      const target =
        heads.find((item) => item.threadId === threadId)?.tombstoneEndSeq ??
        null;
      if (target === null) return { status: 'DONE' };
      const result = await syncTombstonePage(
        storage,
        requestTombstone,
        threadId,
        target,
      );
      if (result.committed.length > 0) {
        postMessage({
          type: 'tombstone-committed',
          threadId,
          tombstones: result.committed.map((item) => ({
            seq: item.messageSeq,
            type: item.type,
          })),
        });
      }
      if (result.status === 'CUTOFF_STALLED') {
        return {
          status: 'CUTOFF_STALLED',
          target: result.target,
          cutoff: result.cutoff,
        };
      }
      return { status: result.status };
    });
  },
  runMetaPage: async (threadId) => {
    const userId = openedUserId;
    if (!userId) return { status: 'DONE' };
    return withUserStorage(userId, async () => {
      const result = await syncGroupMetaPage(
        storage,
        requestGroupMeta,
        threadId,
      );
      if (result.changed) {
        postMessage({
          type: 'group-meta-committed',
          userId: Number(userId),
          threadIds: [threadId],
          patches: result.patch ? [result.patch] : [],
        });
      }
      return { status: result.status };
    });
  },
  readTombProgress: async (threadId) => {
    const userId = openedUserId;
    if (!userId) return null;
    return withUserStorage(userId, async () => {
      const heads = await storage.getThreadResourceHeads();
      const target =
        heads.find((item) => item.threadId === threadId)?.tombstoneEndSeq ??
        null;
      if (target === null) return null;
      const [hwm, cutoff] = await Promise.all([
        storage.getDeletedHwm(threadId),
        storage.getTombstoneCutoff(threadId),
      ]);
      return { target, hwm, cutoff };
    });
  },
  onError: (lane, threadId, error) => {
    console.warn(
      `[${lane === 'tomb' ? 'tombstone' : 'group-meta'}] scheduled round failed for thread ${threadId}; retrying with backoff`,
      error,
    );
  },
});

async function schedulePendingThreadResources(): Promise<void> {
  const pending = await storage.getPendingThreadResourceWork();
  for (const threadId of pending.tombThreadIds) {
    resourceScheduler.wakeTomb(threadId);
  }
  for (const threadId of pending.metaThreadIds) {
    resourceScheduler.wakeMeta(threadId);
  }
}

type StorageRelease = () => void;

function waitForStorageIdle(): Promise<void> {
  if (activeStorageUsers === 0) return Promise.resolve();
  return new Promise((resolve) => idleWaiters.push(resolve));
}

function notifyStorageIdle(): void {
  if (activeStorageUsers !== 0) return;
  const waiters = idleWaiters.splice(0);
  for (const resolve of waiters) resolve();
}

async function acquireUserStorage(userId: string): Promise<StorageRelease> {
  const login = workerLogin;
  if (!login) throw new Error('database worker login is not initialized');
  login.assertAccount(userId);
  const acquire = storageLifecycle.then(async () => {
    login.assertAccount(userId);
    if (openedUserId !== userId) {
      await waitForStorageIdle();
      if (openedUserId !== null) await storage.close();
      if (workerLogin?.id) await storage.openExistingForUser(userId);
      else await storage.openForUser(userId);
      openedUserId = userId;
    }
    activeStorageUsers += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeStorageUsers -= 1;
      notifyStorageIdle();
    };
  });
  storageLifecycle = acquire.then(
    () => undefined,
    () => undefined,
  );
  return acquire;
}

async function withUserStorage<T>(
  userId: string,
  run: () => Promise<T>,
): Promise<T> {
  const release = await acquireUserStorage(userId);
  try {
    return await run();
  } finally {
    release();
  }
}

function enqueueConcurrent(task: () => Promise<void>): void {
  void task().catch((error) => {
    console.warn('[worker] scheduled task failed', error);
  });
}

interface ResolvedProfile {
  publisherNamespaceId: number;
  profileNamespaceId: number;
  account: string;
  rev: number;
  name: string;
  bio: string;
  avatarBase64: string | null;
}

type ProfileResolutionAttempt =
  | { status: 'READY'; profile: ResolvedProfile }
  | { status: 'PENDING'; key: ProfileKey };

const requestProfile = async (
  demand: ProfileDemand,
  options: { evidence?: null } = {},
) => {
  const cached = await storage.findProfileForDemand(demand);
  if (cached) return { status: 'READY', profile: cached } as const;
  const envelope = await shortJson.request<{
    code?: number;
    message?: string;
    data?:
      | { status: 'PENDING'; key: unknown }
      | { status: 'READY'; profile: ResolvedProfile };
  }>(
    URLS.profileResolution,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        Object.hasOwn(options, 'evidence')
          ? { demand, evidence: options.evidence }
          : demand,
      ),
    },
    'profile-resolution',
  );
  if (envelope.code === BusinessCode.FEDERATION_PROFILE_UNRECOVERABLE) {
    // Permanent loss — persist a tomb so the UI renders "gone", then error
    // the observable: there is no profile to deliver. The tomb spans every
    // rev, so the key omits profileRev.
    const t = demand.target;
    await storage.writeProfileTomb({
      publisherNamespaceId: demand.publisherNamespaceId,
      profileNamespaceId: t.profileNamespaceId,
      account: t.account,
    });
    throw new Error('profile permanently lost (UNRECOVERABLE)');
  }
  if (envelope.code !== 0 || !envelope.data)
    throw new Error(envelope.message ?? 'profile resolution failed');
  if (envelope.data.status === 'PENDING') {
    if (options.evidence === null)
      throw new Error('unevidenced profile lookup must not return PENDING');
    return envelope.data as ProfileResolutionAttempt;
  }
  const profile = envelope.data.profile;
  return {
    status: 'READY',
    profile: await storage.commitResolvedProfile({
      publisherNamespaceId: profile.publisherNamespaceId,
      profileNamespaceId: profile.profileNamespaceId,
      account: profile.account,
      rev: profile.rev,
      name: profile.name,
      bio: profile.bio,
      avatarBase64: profile.avatarBase64,
    }),
  } as const;
};

const requestGroupMeta = async (input: {
  threadId: number;
  after: string;
  through: string;
  take: number;
}) => {
  const query = new URLSearchParams({
    threadId: String(input.threadId),
    after: input.after,
    through: input.through,
    take: String(input.take),
  });
  return shortJson.request(
    `${URLS.groupMeta}?${query.toString()}`,
    { credentials: 'same-origin' },
    'group-meta',
  );
};

const requestTombstone = async (input: {
  threadId: number;
  after: number;
  take: number;
  through: number;
  maxMessageSeq?: number;
}) => {
  return shortJson.request(
    URLS.tombstone,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        threadId: input.threadId,
        after: input.after,
        take: input.take,
        through: input.through,
        ...(input.maxMessageSeq === undefined
          ? {}
          : { maxMessageSeq: input.maxMessageSeq }),
      }),
    },
    'tombstone query',
  );
};

export type Request = { cacheDescriptor?: SessionCacheDescriptor | null } & (
  | {
      id: number;
      type: 'schedule-pending-resources';
      userId: string;
    }
  | {
      id: number;
      type: 'resolve-profile';
      userId: string;
      demand: ProfileDemand;
      evidence?: null;
    }
  | {
      id: number;
      type: 'tombstone-cutoff-grown';
      userId: string;
      threadId: number | null;
    }
);

addEventListener('message', ({ data }: MessageEvent<Request>) => {
  void (async () => {
    try {
      const descriptor =
        data.cacheDescriptor == null
          ? null
          : restoreSessionCacheDescriptor(data.cacheDescriptor);
      const id = descriptor?.id ?? null;
      if (workerLogin && workerLogin.id !== id) {
        throw new Error('database worker belongs to a different login session');
      }
      if (!workerLogin) {
        if (descriptor) storage.bindSessionCache(descriptor);
        workerLogin = new LoginConnection(id);
      }
      workerLogin.bindAccount(data.userId);
      const release = await acquireUserStorage(data.userId);
      try {
        if (data.type === 'schedule-pending-resources') {
          await schedulePendingThreadResources();
          postMessage({ id: data.id, ok: true });
          return;
        }
        if (data.type === 'resolve-profile') {
          const result = await requestProfile(data.demand, {
            ...(Object.hasOwn(data, 'evidence')
              ? { evidence: data.evidence }
              : {}),
          });
          postMessage({ id: data.id, ok: true, result });
          return;
        }
        if (data.type === 'tombstone-cutoff-grown') {
          if (data.threadId !== null) resourceScheduler.wakeTomb(data.threadId);
          postMessage({ id: data.id, ok: true });
          return;
        }
      } finally {
        release();
      }
    } catch (error) {
      postMessage({
        id: data.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  })();
});
