import { afterEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { LOCAL_FEDERATION_IDENTITY_ACTIVATED } from './local-federation-identity.events.js';
import { loadFederationRuntimeConfig } from './federation.config.js';
import { FederationHealthSchedulerService } from './federation-health-scheduler.service.js';
import { FederationPeerRuntimeService } from './federation-peer-runtime.service.js';
import { EventEmitter2 } from '@nestjs/event-emitter';

function runtime() {
  return new FederationPeerRuntimeService(new EventEmitter2());
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function discoveryMock() {
  return {
    refreshRoute: vi.fn().mockResolvedValue(undefined),
    refreshPeerCertificateIfNeeded: vi.fn().mockResolvedValue(false),
  } as never;
}

describe('FederationHealthSchedulerService', () => {
  afterEach(() => vi.useRealTimers());

  function fixture() {
    const keypair = {
      initialize: vi.fn().mockResolvedValue(undefined),
      getStatus: vi.fn(() => ({ available: false })),
    };
    const where = vi.fn().mockResolvedValue(undefined);
    const findMany = vi.fn().mockResolvedValue([]);
    const checkHealth = vi.fn().mockResolvedValue('available');
    const discovery = discoveryMock();
    const scheduler = new FederationHealthSchedulerService(
      {
        db: {
          update: vi.fn(() => ({ set: vi.fn(() => ({ where })) })),
          query: { identityNamespace: { findMany } },
        },
      } as never,
      { checkHealth } as never,
      discovery,
      keypair as never,
      runtime(),
    );
    return { scheduler, keypair, where, findMany, checkHealth, discovery };
  }

  it('wakes an unbound bootstrap through the Nest activation event exactly once', async () => {
    vi.useFakeTimers();
    const { scheduler, keypair, where, findMany } = fixture();
    const module = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        { provide: FederationHealthSchedulerService, useValue: scheduler },
      ],
    }).compile();
    await module.init();
    const events = module.get(EventEmitter2);
    try {
      expect(where).not.toHaveBeenCalled();
      expect(findMany).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      const reset = deferred();
      where.mockReturnValueOnce(reset.promise);
      keypair.getStatus.mockReturnValue({ available: true });
      const activation = events.emitAsync(LOCAL_FEDERATION_IDENTITY_ACTIVATED);
      const duplicate = events.emitAsync(LOCAL_FEDERATION_IDENTITY_ACTIVATED);
      const bootstrap = scheduler.onApplicationBootstrap();
      await Promise.resolve();
      expect(where).toHaveBeenCalledOnce();
      expect(findMany).not.toHaveBeenCalled();
      reset.resolve();
      await Promise.all([activation, duplicate, bootstrap]);
      expect(findMany).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(1);
      await events.emitAsync(LOCAL_FEDERATION_IDENTITY_ACTIVATED);
      expect(where).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(
        loadFederationRuntimeConfig().peerKeyRefreshPollMs,
      );
      expect(findMany).toHaveBeenCalledTimes(2);
    } finally {
      await module.close();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['initialization', 'reachability reset'])(
    'does not start after shutdown during %s',
    async (phase) => {
      vi.useFakeTimers();
      const { scheduler, keypair, where, findMany } = fixture();
      keypair.getStatus.mockReturnValue({ available: true });
      const waiting = deferred();
      if (phase === 'initialization')
        keypair.initialize.mockReturnValue(waiting.promise);
      else where.mockReturnValue(waiting.promise);
      const startup = scheduler.onApplicationBootstrap();
      await Promise.resolve();
      scheduler.onApplicationShutdown();
      scheduler.onApplicationShutdown();
      waiting.resolve();
      await startup;
      await scheduler.onIdentityActivated();
      scheduler.startRound();
      expect(findMany).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('allows a later activation to retry a failed startup without creating duplicate timers', async () => {
    vi.useFakeTimers();
    const { scheduler, keypair, where, findMany } = fixture();
    keypair.getStatus.mockReturnValue({ available: true });
    where.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(scheduler.onIdentityActivated()).rejects.toThrow(
      'database unavailable',
    );
    expect(findMany).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await scheduler.onIdentityActivated();
    await scheduler.onIdentityActivated();
    expect(where).toHaveBeenCalledTimes(2);
    expect(findMany).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    scheduler.onApplicationShutdown();
  });

  it('discards a scan that completes after shutdown', async () => {
    const { scheduler, findMany, checkHealth } = fixture();
    let resolve!: (rows: { id: number; domain: string }[]) => void;
    findMany.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    scheduler.startRound();
    scheduler.onApplicationShutdown();
    resolve([{ id: 1, domain: 'peer.example' }]);
    await Promise.resolve();
    expect(checkHealth).not.toHaveBeenCalled();
    expect(findMany).toHaveBeenCalledOnce();
  });

  it('does not drain queued peers or launch discovery after in-flight Health completes during shutdown', async () => {
    const { scheduler, findMany, checkHealth, discovery } = fixture();
    const request = deferred();
    checkHealth.mockReturnValue(request.promise);
    findMany.mockResolvedValueOnce(
      Array.from({ length: 8 }, (_, i) => ({
        id: i + 1,
        domain: `peer-${i}.example`,
      })),
    );
    scheduler.startRound();
    await vi.waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(4));
    scheduler.onApplicationShutdown();
    request.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(checkHealth).toHaveBeenCalledTimes(4);
    expect(findMany).toHaveBeenCalledOnce();
    expect(
      (discovery as { refreshRoute: unknown }).refreshRoute,
    ).not.toHaveBeenCalled();
  });

  it.each(['available', 'degraded', 'unavailable'])(
    'only releases expired cooldown after available periodic Health (%s)',
    async (status) => {
      const pause = runtime();
      await pause.enterCooldown(7, 'limited', 0);
      const checkHealth = vi.fn().mockResolvedValue(status);
      const scheduler = new FederationHealthSchedulerService(
        {
          db: {
            query: {
              identityNamespace: {
                findFirst: vi
                  .fn()
                  .mockResolvedValue({ trustLevel: 'available' }),
              },
            },
          },
        } as never,
        { checkHealth } as never,
        discoveryMock(),
        {} as never,
        pause,
      );
      await (
        scheduler as unknown as {
          runOne(task: { domain: string; namespaceId: number }): Promise<void>;
        }
      ).runOne({ domain: 'peer.example', namespaceId: 7 });
      expect(pause.getCooldown(7) === null).toBe(status === 'available');
    },
  );

  it('does not start Health work until local identity initialization completes', async () => {
    let release!: () => void;
    const identityReady = new Promise<void>((resolve) => {
      release = resolve;
    });
    const initialize = vi.fn(() => identityReady);
    const findMany = vi.fn().mockResolvedValue([]);
    const scheduler = new FederationHealthSchedulerService(
      {
        db: {
          update: vi.fn(() => ({
            set: vi.fn(() => ({ where: vi.fn().mockResolvedValue(undefined) })),
          })),
          query: { identityNamespace: { findMany } },
        },
      } as never,
      { checkHealth: vi.fn() } as never,
      discoveryMock(),
      { initialize, getStatus: () => ({ available: true }) } as never,
      runtime(),
    );
    const startup = scheduler.onApplicationBootstrap();
    await Promise.resolve();
    expect(initialize).toHaveBeenCalledOnce();
    expect(findMany).not.toHaveBeenCalled();
    release();
    await startup;
    scheduler.onApplicationShutdown();
  });

  it('invalidates persisted reachability before starting the first Health round', async () => {
    const where = vi.fn().mockResolvedValue(undefined);
    const set = vi.fn(() => ({ where }));
    const update = vi.fn(() => ({ set }));
    const findMany = vi.fn().mockResolvedValue([]);
    const scheduler = new FederationHealthSchedulerService(
      {
        db: { update, query: { identityNamespace: { findMany } } },
      } as never,
      { checkHealth: vi.fn() } as never,
      discoveryMock(),
      {
        initialize: vi.fn().mockResolvedValue(undefined),
        getStatus: () => ({ available: true }),
      } as never,
      runtime(),
    );

    await scheduler.onApplicationBootstrap();
    scheduler.onApplicationShutdown();

    expect(update).toHaveBeenCalledOnce();
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        trustLevel: 'degraded',
        remoteServiceReachable: false,
        degradationReason: 'awaiting Health after process startup',
      }),
    );
    expect(where).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(findMany).toHaveBeenCalled());
  });

  it('bounds pending work and concurrent Health requests', async () => {
    const peers = Array.from({ length: 12 }, (_, index) => ({
      id: index + 1,
      domain: `peer-${String(index).padStart(2, '0')}.example`,
    }));
    const requests = peers.map(() => deferred());
    const findMany = vi.fn().mockResolvedValueOnce(peers).mockResolvedValue([]);
    const checkHealth = vi.fn((domain: string) => {
      const index = peers.findIndex((row) => row.domain === domain);
      return requests[index].promise;
    });
    const scheduler = new FederationHealthSchedulerService(
      { db: { query: { identityNamespace: { findMany } } } } as never,
      { checkHealth } as never,
      discoveryMock(),
      {
        initialize: vi.fn().mockResolvedValue(undefined),
        getStatus: () => ({ available: true }),
      } as never,
      runtime(),
    );

    scheduler.startRound();
    await vi.waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(4));

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 32 }),
    );
    scheduler.startRound();
    expect(findMany).toHaveBeenCalledOnce();

    requests[0].resolve();
    await vi.waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(5));
  });

  it('does not retry a failed Health request inside the same round', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ id: 1, domain: 'peer.example' }])
      .mockResolvedValueOnce([]);
    const checkHealth = vi.fn().mockRejectedValue(new Error('timeout'));
    const scheduler = new FederationHealthSchedulerService(
      { db: { query: { identityNamespace: { findMany } } } } as never,
      { checkHealth } as never,
      discoveryMock(),
      {
        initialize: vi.fn().mockResolvedValue(undefined),
        getStatus: () => ({ available: true }),
      } as never,
      runtime(),
    );

    scheduler.startRound();
    await vi.waitFor(() => expect(findMany).toHaveBeenCalledTimes(2));

    expect(checkHealth).toHaveBeenCalledExactlyOnceWith('peer.example');
  });
});
