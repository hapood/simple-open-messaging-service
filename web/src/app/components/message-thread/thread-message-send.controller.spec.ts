import { AppDataLifetime } from '../../services/app-data-lifetime.service';
import type { MsgService } from '../../services/message.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import type { ThreadSendOutbox } from '../../services/thread-send-outbox.service';
import { ThreadMessageSendController } from './thread-message-send.controller';
import { of, Subject, throwError } from 'rxjs';

const receipt = { threadId: 7, seq: 12, clientMessageId: 'cid' };
describe('durable non-media sending', () => {
  function setup() {
    const outbox = {
      enqueue: vi.fn().mockResolvedValue(undefined),
      retry: vi.fn(),
      setPhase: vi.fn(),
      confirmPublished: vi.fn(),
    };
    const adapter = {
      sendIntent: vi.fn().mockReturnValue(of({ code: 0, data: { message: receipt } })),
    };
    const host = {
      threadId: (): number | undefined => 7,
      captureQuote: vi.fn((): { seq?: number } | null => null),
      acknowledgeQuote: vi.fn(),
      newClientMessageId: () => 'cid',
      surfaceFailure: vi.fn(),
    };
    const lifecycle = new SessionLifecycleService(new AppDataLifetime());
    const controller = new ThreadMessageSendController(
      adapter as unknown as MsgService,
      host,
      outbox as unknown as ThreadSendOutbox,
      lifecycle,
    );
    return { outbox, adapter, host, controller, lifecycle };
  }

  it('acknowledges durable admission without waiting for publication', async () => {
    const { outbox, adapter, controller } = setup();
    let commit!: () => void;
    const publish = new Subject<unknown>();
    outbox.enqueue.mockReturnValue(
      new Promise<void>((resolve) => {
        commit = resolve;
      }),
    );
    adapter.sendIntent.mockReturnValue(publish.asObservable());
    const sending = controller.text('hello');
    expect(adapter.sendIntent).not.toHaveBeenCalled();
    commit();
    await sending;
    expect(adapter.sendIntent).toHaveBeenCalledWith(
      outbox.enqueue.mock.calls[0]![0],
    );
    expect(outbox.confirmPublished).not.toHaveBeenCalled();
    publish.next({ code: 0, data: { message: receipt } });
    publish.complete();
    await vi.waitFor(() =>
      expect(outbox.confirmPublished).toHaveBeenCalledWith(receipt),
    );
  });

  it('attaches explicit quoteSeq and clientMessageId from composer session admission', async () => {
    const { outbox, host, controller } = setup();
    await controller.text('Hello [@Alice](somfp://user/0/alice)', {
      quoteSeq: 42,
      clientMessageId: 'cid',
      threadId: 7,
    });
    expect(host.captureQuote).not.toHaveBeenCalled();
    expect(outbox.enqueue).toHaveBeenCalledWith({
      clientMessageId: 'cid',
      threadId: 7,
      item: {
        type: 'PURE_TEXT',
        content: JSON.stringify({
          text: 'Hello [@Alice](somfp://user/0/alice)',
          quote: { seq: 42 },
        }),
      },
    });
  });

  it('acknowledges only the captured quote after durable admission', async () => {
    const { outbox, host, controller } = setup();
    const quote = { seq: 3 };
    host.captureQuote.mockReturnValue(quote);
    let commit!: () => void;
    outbox.enqueue.mockReturnValue(
      new Promise<void>((resolve) => {
        commit = resolve;
      }),
    );
    const sending = controller.text('quoted');
    expect(host.acknowledgeQuote).not.toHaveBeenCalled();
    host.captureQuote.mockReturnValue({ seq: 4 });
    commit();
    await sending;
    expect(host.acknowledgeQuote).toHaveBeenCalledExactlyOnceWith(quote);
  });

  it('does not acknowledge the quote if admission fails', async () => {
    const { outbox, host, controller } = setup();
    host.captureQuote.mockReturnValue({ seq: 3 });
    outbox.enqueue.mockRejectedValue(new Error('quota'));
    await expect(controller.text('hello')).rejects.toThrow('quota');
    expect(host.acknowledgeQuote).not.toHaveBeenCalled();
  });

  it('rejects admission without a bound conversation', async () => {
    const { host, outbox, adapter, controller } = setup();
    vi.spyOn(host, 'threadId').mockReturnValue(undefined);
    await expect(controller.text('hello')).rejects.toThrow(
      'No conversation bound',
    );
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(adapter.sendIntent).not.toHaveBeenCalled();
  });

  it('does not send when admission fails', async () => {
    const { outbox, adapter, controller } = setup();
    outbox.enqueue.mockRejectedValue(new Error('quota'));
    await expect(controller.text('hello')).rejects.toThrow('quota');
    expect(adapter.sendIntent).not.toHaveBeenCalled();
  });

  it('executes a stored link without creating another intent', async () => {
    const { outbox, adapter, controller } = setup();
    const task = {
      clientMessageId: 'cid',
      threadId: 7,
      item: { type: 'LINK' as const, generationId: 'generation' },
    };
    await controller.execute(task);
    expect(outbox.retry).not.toHaveBeenCalled();
    expect(adapter.sendIntent).toHaveBeenCalledWith(task);
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(outbox.confirmPublished).toHaveBeenCalledWith(receipt);
  });

  it('keeps a network failure retryable', async () => {
    const { outbox, adapter, controller } = setup();
    adapter.sendIntent.mockReturnValue(throwError(() => new Error('offline')));
    await controller.text('hello');
    expect(outbox.setPhase).toHaveBeenCalledWith('cid', 'failed');
  });

  it.each([
    undefined,
    { ...receipt, clientMessageId: 'wrong' },
    { ...receipt, threadId: 8 },
  ])('rejects missing or mismatched receipts', async (message) => {
    const { outbox, adapter, controller } = setup();
    adapter.sendIntent.mockReturnValue(of({ code: 0, data: { message } }));
    await controller.text('hello');
    expect(outbox.confirmPublished).not.toHaveBeenCalled();
    expect(outbox.setPhase).toHaveBeenCalledWith('cid', 'failed');
  });

  it.each([true, false])(
    'ignores stale network completion (success=%s)',
    async (success) => {
      const { outbox, adapter, host, controller, lifecycle } = setup();
      const finish = new Subject<unknown>();
      adapter.sendIntent.mockReturnValue(finish.asObservable());
      await controller.link('generation');
      lifecycle.invalidateSession();
      finish.next(
        success ? { code: 0, data: { message: receipt } } : { code: 1 },
      );
      finish.complete();
      await Promise.resolve();
      expect(outbox.confirmPublished).not.toHaveBeenCalled();
      expect(outbox.setPhase).not.toHaveBeenCalled();
      expect(host.surfaceFailure).not.toHaveBeenCalled();
    },
  );
});
