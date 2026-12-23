import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { AccountThreadStateService } from '../account-thread-state/account-thread-state.service.js';
import { BusinessException } from '../common/business.exception.js';
import { QuoteOriginQueryDto } from '../dto/quote-origin.dto.js';
import { QuoteOriginEventsService } from '../message/quote-origin-events.service.js';
import { MessageQuoteOriginController } from './message-quote-origin.controller.js';

const target = { threadId: 5, namespaceId: 8, originSeq: 32 };
const scan = { threadId: 5, namespaceId: 8, first: 31, last: 32 };
const request = { user: { userId: 9 } };

async function harness() {
  const lookup = vi.fn().mockResolvedValue({ thread: { type: 'GROUP' } });
  const module = await Test.createTestingModule({
    providers: [
      {
        provide: AccountThreadStateService,
        useValue: { findActiveParticipantWithThread: lookup },
      },
    ],
  }).compile();
  const events = new QuoteOriginEventsService();
  const controller = new MessageQuoteOriginController(
    module.get(AccountThreadStateService),
    events,
  );
  return { lookup, events, controller };
}

describe('reference origin SSE', () => {
  it('registers before ready, filters all coordinates and detaches on cancellation', async () => {
    const { controller, events, lookup } = await harness();
    const stream = await controller.quoteOrigin(request, target);
    const wakes: unknown[] = [];
    const subscription = stream.subscribe((event) => {
      if (event.type !== 'quote-origin') return;
      wakes.push(event.data);
      if (wakes.length === 1) {
        events.publishCommitted({ ...scan, namespaceId: 9 });
        events.publishCommitted({ ...scan, threadId: 6 });
        events.publishCommitted({ ...scan, last: 31 });
        events.publishCommitted(scan);
      }
    });
    await vi.waitFor(() => expect(wakes).toEqual([target, target]));
    expect(lookup).toHaveBeenCalledWith(9, 5);
    events.publishCommitted(scan);
    subscription.unsubscribe();
    events.publishCommitted(scan);
    await Promise.resolve();
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(wakes).toEqual([target, target]);
  });

  it('rejects nonmembers and stops on revocation', async () => {
    const { controller, events, lookup } = await harness();
    lookup.mockResolvedValueOnce(null);
    await expect(
      controller.quoteOrigin(request, target),
    ).rejects.toBeInstanceOf(BusinessException);
    const stream = await controller.quoteOrigin(request, target);
    const wake = vi.fn();
    const subscription = stream.subscribe((event) => {
      if (event.type === 'quote-origin') wake();
    });
    lookup.mockResolvedValueOnce(null);
    events.publishCommitted(scan);
    await vi.waitFor(() => expect(subscription.closed).toBe(true));
    expect(wake).toHaveBeenCalledOnce();
  });

  it('requires positive remote coordinates without a local seq', async () => {
    const dto = plainToInstance(QuoteOriginQueryDto, {
      threadId: '5',
      namespaceId: '8',
      originSeq: '32',
    });
    expect(dto).toEqual(target);
    expect(await validate(dto)).toHaveLength(0);
    dto.namespaceId = 0;
    dto.originSeq = 1.5;
    dto.threadId = 2 ** 31;
    expect(await validate(dto)).toHaveLength(3);
  });
});
