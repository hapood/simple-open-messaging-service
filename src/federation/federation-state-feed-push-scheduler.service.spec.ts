import { BusinessException } from '../common/business.exception.js';
import { describe, expect, it, vi } from 'vitest';
import { FederationStateFeedPushSchedulerService } from './federation-state-feed-push-scheduler.service.js';

function harness() {
  const stateFeedPush = {
    pushDomains: vi.fn().mockResolvedValue(undefined),
  };
  const peerLifecycle = {
    listTrustedPeerDomains: vi.fn().mockResolvedValue([]),
  };
  const namespaces = {
    activePeerDomainForNamespace: vi.fn(async (namespaceId: number) =>
      namespaceId === 1 ? 'a.test' : namespaceId === 2 ? 'b.test' : null,
    ),
  };
  const client = { send: vi.fn().mockResolvedValue(undefined) };
  const keypair = {
    initialize: vi.fn().mockResolvedValue(undefined),
    getStatus: vi.fn().mockReturnValue({ available: true }),
  };
  return {
    stateFeedPush,
    peerLifecycle,
    namespaces,
    client,
    keypair,
    scheduler: new FederationStateFeedPushSchedulerService(
      stateFeedPush as never,
      peerLifecycle as never,
      namespaces as never,
      client as never,
      keypair as never,
    ),
  };
}

describe('FederationStateFeedPushSchedulerService', () => {
  it('skips startup publication when the local identity is unavailable', async () => {
    const { scheduler, keypair, peerLifecycle, stateFeedPush, client } =
      harness();
    keypair.getStatus.mockReturnValue({ available: false });
    try {
      await scheduler.onApplicationBootstrap();

      expect(keypair.initialize).toHaveBeenCalledOnce();
      expect(keypair.getStatus).toHaveBeenCalledOnce();
      expect(peerLifecycle.listTrustedPeerDomains).not.toHaveBeenCalled();
      expect(stateFeedPush.pushDomains).not.toHaveBeenCalled();
      expect(client.send).not.toHaveBeenCalled();
    } finally {
      await scheduler.onModuleDestroy();
    }
  });

  it('publishes trusted peer namespaces on startup', async () => {
    const { scheduler, stateFeedPush, peerLifecycle } = harness();
    peerLifecycle.listTrustedPeerDomains.mockResolvedValue([
      'a.test',
      'b.test',
    ]);

    await scheduler.onApplicationBootstrap();

    expect(stateFeedPush.pushDomains).toHaveBeenCalledWith([
      'a.test',
      'b.test',
    ]);
  });

  it('coalesces one namespace independently and enforces the minimum interval', async () => {
    vi.useFakeTimers();
    try {
      const { scheduler, client } = harness();

      scheduler.onPush({ namespaceId: 1 });
      scheduler.onPush({ namespaceId: 1 });
      scheduler.onPush({ namespaceId: 2 });
      await vi.advanceTimersByTimeAsync(0);
      expect(client.send.mock.calls).toEqual([['a.test'], ['b.test']]);

      scheduler.onPush({ namespaceId: 1 });
      scheduler.onPush({ namespaceId: 1 });
      await vi.advanceTimersByTimeAsync(999);
      expect(client.send).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(client.send).toHaveBeenCalledTimes(3);
      expect(client.send).toHaveBeenLastCalledWith('a.test');
      await scheduler.onModuleDestroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries temporary failures but drops permanent business failures', async () => {
    vi.useFakeTimers();
    try {
      const { scheduler, client } = harness();
      client.send
        .mockRejectedValueOnce(new Error('temporary'))
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new BusinessException(1000, 'permanent', 400));

      scheduler.onPush({ namespaceId: 1 });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(client.send).toHaveBeenCalledTimes(2);

      scheduler.onPush({ namespaceId: 2 });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(client.send).toHaveBeenCalledTimes(3);
      await scheduler.onModuleDestroy();
    } finally {
      vi.useRealTimers();
    }
  });
});
