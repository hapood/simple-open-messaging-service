import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consumeAdminSse } from '@/lib/sse-client';
import { recognizeFederationPeerStream } from './federation';

vi.mock('@/lib/sse-client', () => ({ consumeAdminSse: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

describe('recognizeFederationPeerStream', () => {
  it.each(['pending', 'recognized'] as const)(
    'preserves a %s result and closes the transport',
    async (status) => {
      const result = {
        domain: 'qifa.ai',
        status,
        message: 'verification in progress',
      };
      vi.mocked(consumeAdminSse).mockImplementation(async (_url, options) => {
        options.onFrame({
          event: 'stage',
          data: JSON.stringify({ stage: 'WAITING_PEER_VERIFICATION' }),
        });
        options.onFrame({ event: 'done', data: JSON.stringify(result) });
        expect(options.signal.aborted).toBe(true);
        options.signal.throwIfAborted();
      });
      const onStage = vi.fn();
      await expect(
        recognizeFederationPeerStream('qifa.ai', { onStage }),
      ).resolves.toEqual(result);
      expect(onStage).toHaveBeenCalledWith('WAITING_PEER_VERIFICATION');
      expect(consumeAdminSse).toHaveBeenCalledOnce();
    },
  );

  it.each(['available', 'unavailable', 'blocked', undefined])(
    'rejects unsupported result status %s rather than inventing success',
    async (status) => {
      vi.mocked(consumeAdminSse).mockImplementation(async (_url, options) => {
        options.onFrame({
          event: 'done',
          data: JSON.stringify({ domain: 'qifa.ai', status }),
        });
      });
      await expect(recognizeFederationPeerStream('qifa.ai')).rejects.toThrow(
        'Invalid federation handshake result',
      );
    },
  );

  it('forwards cancellation without retrying the stream', async () => {
    const controller = new AbortController();
    vi.mocked(consumeAdminSse).mockImplementation(async (_url, options) => {
      controller.abort();
      expect(options.signal.aborted).toBe(true);
      options.signal.throwIfAborted();
    });
    await expect(
      recognizeFederationPeerStream('qifa.ai', { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(consumeAdminSse).toHaveBeenCalledOnce();
  });

  it('reports server failure diagnostics and rejects an incomplete stream', async () => {
    vi.mocked(consumeAdminSse)
      .mockImplementationOnce(async (_url, options) => {
        options.onFrame({
          event: 'error',
          data: JSON.stringify({ message: 'peer unreachable' }),
        });
      })
      .mockResolvedValueOnce();
    await expect(recognizeFederationPeerStream('qifa.ai')).rejects.toThrow(
      'peer unreachable',
    );
    await expect(recognizeFederationPeerStream('qifa.ai')).rejects.toThrow(
      'stream closed without a result',
    );
  });
});
