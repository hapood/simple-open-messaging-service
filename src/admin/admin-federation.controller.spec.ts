import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MessageEvent } from '@nestjs/common';
import { firstValueFrom, toArray } from 'rxjs';
import { AdminFederationController } from './admin-federation.controller.js';
import { SSE_HEARTBEAT_EVENT } from '../../shared/sse-policy.js';
import { BusinessException } from '../common/business.exception.js';
import { BusinessCode } from '../common/business-code.js';

function createController(overrides?: {
  identityDomain?: string | null;
  recognize?: ReturnType<typeof vi.fn>;
  subscribeProgress?: ReturnType<typeof vi.fn>;
}) {
  const recognize = overrides?.recognize ?? vi.fn();
  const subscribeProgress =
    overrides?.subscribeProgress ??
    vi.fn((_domain: string, listener: (stage: string) => void) => {
      listener('DISCOVERING');
      return vi.fn();
    });

  const controller = new AdminFederationController(
    {} as never,
    {} as never,
    {} as never,
    {
      getIdentityDomain: () => overrides?.identityDomain ?? 'self.example.com',
    } as never,
    { recognize, subscribeProgress } as never,
    {} as never,
  );

  return { controller, recognize, subscribeProgress };
}

describe('AdminFederationController.recognizePeerStream', () => {
  afterEach(() => vi.useRealTimers());

  it('waits between verification attempts and stops after eight retries with pending intact', async () => {
    vi.useFakeTimers();
    const result = {
      domain: 'qifa.ai',
      status: 'pending',
      message: 'verification in progress',
    };
    const recognize = vi.fn().mockResolvedValue(result);
    const { controller } = createController({ recognize });
    const completed = vi.fn();
    const events: MessageEvent[] = [];
    controller.recognizePeerStream('qifa.ai').subscribe({
      next: (event) => events.push(event),
      complete: completed,
    });
    await vi.advanceTimersByTimeAsync(1999);
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(completed).not.toHaveBeenCalled();
    expect(events).toContainEqual({
      type: 'stage',
      data: { stage: 'WAITING_PEER_VERIFICATION' },
    });
    await vi.advanceTimersByTimeAsync(14001);
    expect(recognize).toHaveBeenCalledTimes(9);
    expect(events.at(-1)).toEqual({ type: 'done', data: result });
    expect(completed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60000);
    expect(recognize).toHaveBeenCalledTimes(9);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('finishes as recognized when verification completes on a retry', async () => {
    vi.useFakeTimers();
    const recognize = vi
      .fn()
      .mockResolvedValueOnce({
        domain: 'qifa.ai',
        status: 'pending',
        message: 'verification in progress',
      })
      .mockResolvedValue({ domain: 'qifa.ai', status: 'recognized' });
    const { controller } = createController({ recognize });
    const result = firstValueFrom(
      controller.recognizePeerStream('qifa.ai').pipe(toArray()),
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect((await result).at(-1)).toEqual({
      type: 'done',
      data: { domain: 'qifa.ai', status: 'recognized' },
    });
    expect(recognize).toHaveBeenCalledTimes(2);
  });

  it.each(['waiting for administrator approval', undefined])(
    'does not poll a pending result with reason %s',
    async (message) => {
      const result = { domain: 'qifa.ai', status: 'pending', message };
      const recognize = vi.fn().mockResolvedValue(result);
      const { controller } = createController({ recognize });
      const events = await firstValueFrom(
        controller.recognizePeerStream('qifa.ai').pipe(toArray()),
      );
      expect(events.at(-1)).toEqual({ type: 'done', data: result });
      expect(recognize).toHaveBeenCalledOnce();
    },
  );

  it('cancels pending waits and detaches progress when the client disconnects', async () => {
    vi.useFakeTimers();
    const unsubscribe = vi.fn();
    const recognize = vi.fn().mockResolvedValue({
      domain: 'qifa.ai',
      status: 'pending',
      message: 'verification in progress',
    });
    const { controller } = createController({
      recognize,
      subscribeProgress: vi.fn(() => unsubscribe),
    });
    const next = vi.fn();
    const subscription = controller
      .recognizePeerStream('qifa.ai')
      .subscribe(next);
    await vi.advanceTimersByTimeAsync(1000);
    subscription.unsubscribe();
    const eventCount = next.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60000);
    expect(recognize).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledTimes(eventCount);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects recognizing the local identity domain', () => {
    const { controller } = createController({
      identityDomain: 'qifa.ai',
    });
    expect(() => controller.recognizePeerStream('qifa.ai')).toThrow(
      'local identity is not a federation peer',
    );
  });

  it('emits heartbeat, stages, and done then completes when recognized', async () => {
    const recognize = vi.fn().mockResolvedValue({
      domain: 'qifa.ai',
      status: 'recognized',
    });
    const { controller } = createController({ recognize });

    const events = await firstValueFrom(
      controller.recognizePeerStream('qifa.ai').pipe(toArray()),
    );

    expect(events[0]?.type).toBe(SSE_HEARTBEAT_EVENT);
    expect(events.some((e) => e.type === 'stage')).toBe(true);
    expect(events[events.length - 1]).toEqual({
      type: 'done',
      data: { domain: 'qifa.ai', status: 'recognized' },
    });
  });

  it.each([
    {
      kind: 'unexpected Error',
      error: new Error('SQL parameters: secret-token'),
      message: 'internal error',
    },
    {
      kind: 'non-Error rejection',
      error: 'SQL parameters: secret-token',
      message: 'internal error',
    },
    {
      kind: 'business failure',
      error: new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'peer domain is invalid',
      ),
      message: 'peer domain is invalid',
    },
  ])(
    'emits a safe error frame and cleans up on $kind',
    async ({ error, message }) => {
      vi.useFakeTimers();
      const recognize = vi.fn().mockRejectedValue(error);
      const unsubscribe = vi.fn();
      const { controller } = createController({
        recognize,
        subscribeProgress: vi.fn(() => unsubscribe),
      });

      const events = await firstValueFrom(
        controller.recognizePeerStream('qifa.ai').pipe(toArray()),
      );

      expect(
        events.filter((event) => event.type !== SSE_HEARTBEAT_EVENT),
      ).toEqual([{ type: 'error', data: { message } }]);
      expect(JSON.stringify(events)).not.toContain('secret-token');
      expect(recognize).toHaveBeenCalledOnce();
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
