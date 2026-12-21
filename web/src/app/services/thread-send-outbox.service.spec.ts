import { BrowserSendFiles } from './browser-send-files.service';
import { TestBed } from '@angular/core/testing';
import { failedMatchingIntentIds, ThreadSendOutbox, type PendingSendTask, type SendingTask } from './thread-send-outbox.service';
import { ClientStorage } from './client-storage';
import { SessionLifecycleService } from './session-lifecycle.service';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const task: PendingSendTask = {
  clientMessageId: 'cid', threadId: 7,
  item: { type: 'LINK', generationId: 'original-generation' },
};

describe('durable sending task projection', () => {
  let outbox: ThreadSendOutbox;
  let lifecycle: SessionLifecycleService;
  let database: {
    enqueuePendingSend: ReturnType<typeof vi.fn>;
    pendingSends: ReturnType<typeof vi.fn>;
    pendingSend: ReturnType<typeof vi.fn>;
    removePendingSend: ReturnType<typeof vi.fn>;
    clearPendingSends: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    database = {
      enqueuePendingSend: vi.fn().mockResolvedValue(undefined),
      pendingSends: vi.fn().mockResolvedValue([task]),
      pendingSend: vi.fn().mockResolvedValue(task),
      removePendingSend: vi.fn().mockResolvedValue(undefined),
      clearPendingSends: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({ providers: [{ provide: ClientStorage, useValue: database }] });
    lifecycle = TestBed.inject(SessionLifecycleService);
    outbox = TestBed.inject(ThreadSendOutbox);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('publishes only after durable admission completes', async () => {
    let commit!: () => void;
    database.enqueuePendingSend.mockReturnValue(new Promise<void>(resolve => { commit = resolve; }));
    const pending = outbox.enqueue(task);
    await vi.waitFor(() => expect(database.enqueuePendingSend).toHaveBeenCalled());
    expect(outbox.tasks()).toEqual([]);
    commit();
    await pending;
    expect(outbox.tasks()).toEqual([{ task, execution: { kind: 'message', phase: 'sending' } }]);
    expect(database.enqueuePendingSend).toHaveBeenCalledWith(task);
  });

  it('admits attachment metadata and original upload identity as one complete intent', async () => {
    const attachment: PendingSendTask = {
      clientMessageId: 'attachment', threadId: 7,
      item: { type: 'FILE', file: { partId: 'original-part', path: 'runtime-file', size: 10, name: 'file.bin', mimeType: 'application/x-custom' } },
    };
    await outbox.enqueue(attachment);
    expect(database.enqueuePendingSend).toHaveBeenCalledWith(attachment);
    expect(outbox.get('attachment')).toEqual({ task: attachment, execution: {
      kind: 'attachment', phase: 'sending', loaded: 0, total: 0, startedAt: 0, failure: null,
    } });
  });

  it('does not create a task when persistence fails', async () => {
    database.enqueuePendingSend.mockRejectedValue(new Error('quota'));
    await expect(outbox.enqueue(task)).rejects.toThrow('quota');
    expect(outbox.tasks()).toEqual([]);
  });

  it('restores remaining rows as failed without writing or executing them', async () => {
    await outbox.restore();
    expect(outbox.forThread(7)).toEqual([{ task, execution: { kind: 'message', phase: 'failed' } }]);
    expect(outbox.forThread(8)).toEqual([]);
    expect(database.enqueuePendingSend).not.toHaveBeenCalled();
    expect(outbox.failures()).toHaveLength(1);
  });

  it('does not reset live execution on repeated restore but reloads after explicit recreation', async () => {
    await outbox.restore();
    outbox.setPhase('cid', 'sending');
    await outbox.restore();
    expect(database.pendingSends).toHaveBeenCalledTimes(1);
    expect(outbox.get('cid')?.execution.phase).toBe('sending');
    database.pendingSends.mockResolvedValue([]);
    await outbox.restore(true);
    expect(outbox.tasks()).toEqual([]);
  });

  it('retries the database request rather than a display-card snapshot', async () => {
    await outbox.restore();
    expect(await outbox.retry('cid')).toEqual(task);
    expect(database.pendingSend).toHaveBeenCalledWith('cid');
    expect(outbox.get('cid')?.execution.phase).toBe('sending');
    expect(database.enqueuePendingSend).not.toHaveBeenCalled();
  });

  it('does not retry a newly admitted running send', async () => {
    await outbox.enqueue(task);
    expect(await outbox.retry('cid')).toBeNull();
    expect(database.pendingSend).not.toHaveBeenCalled();
  });

  it('claims a restored failure only once across concurrent retries', async () => {
    await outbox.restore();
    const read = deferred<PendingSendTask>();
    database.pendingSend.mockReturnValue(read.promise);
    const first = outbox.retry('cid');
    const second = outbox.retry('cid');
    await vi.waitFor(() => expect(database.pendingSend).toHaveBeenCalledTimes(1));
    read.resolve(task);
    expect(await first).toEqual(task);
    expect(await second).toBeNull();
    expect(database.pendingSend).toHaveBeenCalledTimes(1);
    expect(outbox.get('cid')?.execution.phase).toBe('sending');
  });

  it('does not resurrect a task when publication races an outstanding retry read', async () => {
    await outbox.restore();
    const read = deferred<PendingSendTask>();
    database.pendingSend.mockReturnValueOnce(read.promise);
    const retry = outbox.retry('cid');
    await vi.waitFor(() => expect(database.pendingSend).toHaveBeenCalledTimes(1));
    const publication = outbox.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'cid' });
    read.resolve(task);
    expect(await retry).toBeNull();
    await publication;
    outbox.acknowledgePreview(7, 12);
    expect(outbox.tasks()).toEqual([]);
    expect(await outbox.retry('cid')).toBeNull();
  });

  it('lets explicit removal invalidate a retry whose durable read is outstanding', async () => {
    await outbox.restore();
    const read = deferred<PendingSendTask>();
    database.pendingSend.mockReturnValueOnce(read.promise);
    const retry = outbox.retry('cid');
    await vi.waitFor(() => expect(database.pendingSend).toHaveBeenCalledTimes(1));
    const removal = outbox.remove('cid');
    read.resolve(task);
    expect(await retry).toBeNull();
    await removal;
    expect(outbox.get('cid')).toBeUndefined();
  });

  it('does not let queued history confirmation remove an admitted retry', async () => {
    await outbox.restore();
    const read = deferred<PendingSendTask>();
    database.pendingSend.mockReturnValueOnce(read.promise);
    const retry = outbox.retry('cid');
    await vi.waitFor(() => expect(database.pendingSend).toHaveBeenCalledTimes(1));
    const history = outbox.confirm(7, ['cid']);
    read.resolve(task);
    expect(await retry).toEqual(task);
    await history;
    expect(database.removePendingSend).not.toHaveBeenCalled();
    expect(outbox.get('cid')?.execution.phase).toBe('sending');
  });

  it('revalidates the selected failed generation after a history read', async () => {
    await outbox.restore();
    const read = deferred<PendingSendTask>();
    database.pendingSend.mockReturnValueOnce(read.promise);
    const history = outbox.confirm(7, ['cid']);
    await vi.waitFor(() => expect(database.pendingSend).toHaveBeenCalledTimes(1));
    outbox.setPhase('cid', 'sending');
    outbox.setPhase('cid', 'failed');
    read.resolve(task);
    await history;
    expect(database.removePendingSend).not.toHaveBeenCalled();
    expect(outbox.get('cid')).toBeDefined();
  });

  it('serializes a retry behind history deletion without recreating the removed row', async () => {
    await outbox.restore();
    const deletion = deferred<void>();
    database.removePendingSend.mockReturnValueOnce(deletion.promise);
    const history = outbox.confirm(7, ['cid']);
    await vi.waitFor(() => expect(database.removePendingSend).toHaveBeenCalledTimes(1));
    const retry = outbox.retry('cid');
    deletion.resolve();
    await history;
    expect(await retry).toBeNull();
    expect(outbox.get('cid')).toBeUndefined();
  });

  it('does not admit a retry after its session is invalidated during the read', async () => {
    await outbox.restore();
    const read = deferred<PendingSendTask>();
    database.pendingSend.mockReturnValueOnce(read.promise);
    const retry = outbox.retry('cid');
    await vi.waitFor(() => expect(database.pendingSend).toHaveBeenCalledTimes(1));
    lifecycle.invalidateSession();
    read.resolve(task);
    await expect(retry).rejects.toThrow();
    expect(outbox.tasks()).toEqual([]);
  });

  it('does not block a different intent behind a slow retry read', async () => {
    const other = { ...task, clientMessageId: 'other' };
    database.pendingSends.mockResolvedValue([task, other]);
    await outbox.restore();
    const read = deferred<PendingSendTask>();
    database.pendingSend.mockImplementation((id: string) => id === 'cid' ? read.promise : Promise.resolve(other));
    const retry = outbox.retry('cid');
    expect(await outbox.retry('other')).toEqual(other);
    read.resolve(task);
    expect(await retry).toEqual(task);
  });

  it('confirms each identity once and does not delete another thread task', async () => {
    await outbox.restore();
    database.pendingSend.mockImplementation(async (cid: string) => cid === 'cid' ? task : { ...task, clientMessageId: cid, threadId: 8 });
    await outbox.confirm(7, ['cid', 'cid', 'other']);
    expect(database.removePendingSend).toHaveBeenCalledExactlyOnceWith('cid');
    expect(outbox.tasks()).toEqual([]);
  });

  it('releases browser files only after their durable record is removed', async () => {
    const files = TestBed.inject(BrowserSendFiles);
    const descriptor = files.retain(new File(['data'], 'file.bin'), 'part');
    const attachment: PendingSendTask = { clientMessageId: 'file', threadId: 7, item: { type: 'FILE', file: descriptor } };
    await outbox.enqueue(attachment);
    database.pendingSend.mockResolvedValue(attachment);
    database.removePendingSend.mockRejectedValueOnce(new Error('busy'));
    await expect(outbox.remove('file')).rejects.toThrow('busy');
    expect(files.resolve(descriptor).size).toBe(4);
    await outbox.remove('file');
    expect(() => files.resolve(descriptor)).toThrow('Please cancel and upload again');
  });

  it('releases unreferenced browser files after explicit full database recreation', async () => {
    const files = TestBed.inject(BrowserSendFiles);
    const descriptor = files.retain(new File(['data'], 'file.bin'), 'part');
    await outbox.enqueue({ clientMessageId: 'file', threadId: 7, item: { type: 'FILE', file: descriptor } });
    database.pendingSends.mockResolvedValue([]);
    await outbox.restore(true);
    expect(outbox.tasks()).toEqual([]);
    expect(files.bytes()).toBe(0);
    expect(() => files.resolve(descriptor)).toThrow('Please cancel and upload again');
  });

  it('retains the projection if durable deletion fails', async () => {
    await outbox.restore();
    database.removePendingSend.mockRejectedValueOnce(new Error('busy'));
    await expect(outbox.remove('cid')).rejects.toThrow('busy');
    expect(outbox.get('cid')).toBeDefined();
    await outbox.remove('cid');
    expect(outbox.tasks()).toEqual([]);
  });

  it('does not publish an old admission after session invalidation', async () => {
    let commit!: () => void;
    database.enqueuePendingSend.mockReturnValue(new Promise<void>(resolve => { commit = resolve; }));
    const pending = outbox.enqueue(task);
    await vi.waitFor(() => expect(database.enqueuePendingSend).toHaveBeenCalled());
    lifecycle.invalidateSession();
    commit();
    await expect(pending).rejects.toThrow();
    expect(outbox.tasks()).toEqual([]);
  });

  it('retires execution but retains successful publication until its preview catches up', async () => {
    await outbox.enqueue(task);
    const receipt = { threadId: 7, seq: 12, clientMessageId: 'cid' };
    await outbox.confirmPublished(receipt);
    expect(outbox.tasks()).toEqual([]);
    expect(outbox.published()).toEqual([receipt]);
    outbox.acknowledgePreview(7, 11);
    expect(outbox.published()).toEqual([receipt]);
    outbox.acknowledgePreview(8, 20);
    expect(outbox.published()).toEqual([receipt]);
    outbox.acknowledgePreview(7, 13);
    expect(outbox.published()).toEqual([]);
  });

  it('automatically retries cleanup without failing publication or exposing a retryable task', async () => {
    vi.useFakeTimers();
    await outbox.enqueue(task);
    database.removePendingSend.mockRejectedValueOnce(new Error('busy'));
    await expect(outbox.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'cid' })).resolves.toBeUndefined();
    outbox.setPhase('cid', 'failed');
    expect(outbox.get('cid')?.execution.phase).toBe('sending');
    expect(outbox.failures()).toEqual([]);
    expect(await outbox.retry('cid')).toBeNull();
    outbox.acknowledgePreview(7, 12);
    expect(outbox.published()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(database.removePendingSend).toHaveBeenCalledTimes(2);
    expect(outbox.get('cid')).toBeUndefined();
    outbox.acknowledgePreview(7, 12);
    expect(outbox.published()).toEqual([]);
    expect(outbox.publishedSequences().get(7)).toBe(12);
  });

  it('cancels scheduled cleanup on session invalidation', async () => {
    vi.useFakeTimers();
    await outbox.enqueue(task);
    database.removePendingSend.mockRejectedValue(new Error('busy'));
    await outbox.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'cid' });
    lifecycle.invalidateSession();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(database.removePendingSend).toHaveBeenCalledTimes(1);
    expect(outbox.published()).toEqual([]);
    expect(outbox.publishedSequences().size).toBe(0);
  });

  it('does not schedule cleanup after an in-flight deletion fails in an invalidated session', async () => {
    vi.useFakeTimers();
    await outbox.enqueue(task);
    const deletion = deferred<void>();
    database.removePendingSend.mockReturnValue(deletion.promise);
    const pending = outbox.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'cid' });
    await vi.advanceTimersByTimeAsync(0);
    expect(database.removePendingSend).toHaveBeenCalledTimes(1);
    lifecycle.invalidateSession();
    deletion.reject(new Error('busy'));
    await pending;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(database.removePendingSend).toHaveBeenCalledTimes(1);
    expect(outbox.tasks()).toEqual([]);
  });

  it('releases attachment bytes only after automatic durable cleanup succeeds', async () => {
    vi.useFakeTimers();
    const files = TestBed.inject(BrowserSendFiles);
    const file = files.retain(new File(['data'], 'file.bin'), 'part');
    const attachment: PendingSendTask = { ...task, item: { type: 'FILE', file } };
    await outbox.enqueue(attachment);
    database.pendingSend.mockResolvedValue(attachment);
    database.removePendingSend.mockRejectedValueOnce(new Error('busy'));
    await outbox.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'cid' });
    outbox.failUpload('cid', { kind: 'transport', message: 'late failure' });
    expect(outbox.get('cid')?.execution.phase).toBe('sending');
    expect(files.bytes()).toBe(4);
    await vi.advanceTimersByTimeAsync(250);
    expect(files.bytes()).toBe(0);
  });

  it('shares a deferred cleanup across duplicate publication receipts', async () => {
    await outbox.enqueue(task);
    const deletion = deferred<void>();
    database.removePendingSend.mockReturnValueOnce(deletion.promise);
    const receipt = { threadId: 7, seq: 12, clientMessageId: 'cid' };
    const first = outbox.confirmPublished(receipt);
    const second = outbox.confirmPublished(receipt);
    await vi.waitFor(() => expect(database.removePendingSend).toHaveBeenCalledTimes(1));
    outbox.acknowledgePreview(7, 12);
    expect(outbox.published()).toEqual([receipt]);
    deletion.resolve();
    await Promise.all([first, second]);
    expect(database.removePendingSend).toHaveBeenCalledTimes(1);
    outbox.acknowledgePreview(7, 12);
    expect(outbox.published()).toEqual([]);
  });

  it('cleans up independent publications without lowering their thread high-water mark', async () => {
    vi.useFakeTimers();
    const other = { ...task, clientMessageId: 'other' };
    await outbox.enqueue(task);
    await outbox.enqueue(other);
    database.pendingSend.mockImplementation(async (id: string) => id === 'cid' ? task : other);
    database.removePendingSend.mockRejectedValueOnce(new Error('busy'));
    await outbox.confirmPublished({ threadId: 7, seq: 14, clientMessageId: 'cid' });
    await outbox.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'other' });
    outbox.acknowledgePreview(7, 12);
    expect(outbox.published()).toEqual([{ threadId: 7, seq: 14, clientMessageId: 'cid' }]);
    expect(outbox.publishedSequences().get(7)).toBe(14);
    await vi.advanceTimersByTimeAsync(250);
    outbox.acknowledgePreview(7, 14);
    expect(outbox.published()).toEqual([]);
  });

  it('cancels a pending reconciliation timer when explicit removal succeeds', async () => {
    vi.useFakeTimers();
    await outbox.enqueue(task);
    database.removePendingSend.mockRejectedValueOnce(new Error('busy'));
    await outbox.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'cid' });
    await outbox.remove('cid');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(database.removePendingSend).toHaveBeenCalledTimes(2);
  });

  it('cancels cleanup timers when the outbox is destroyed', async () => {
    vi.useFakeTimers();
    await outbox.enqueue(task);
    database.removePendingSend.mockRejectedValue(new Error('busy'));
    await outbox.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'cid' });
    TestBed.resetTestingModule();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(database.removePendingSend).toHaveBeenCalledTimes(1);
  });

  it('restores an unretired intent after restart for idempotent replay', async () => {
    vi.useFakeTimers();
    await outbox.enqueue(task);
    database.removePendingSend.mockRejectedValueOnce(new Error('busy'));
    await outbox.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'cid' });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: ClientStorage, useValue: database }] });
    const restored = TestBed.inject(ThreadSendOutbox);
    await restored.restore();
    expect(await restored.retry('cid')).toEqual(task);
    await restored.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'cid' });
    expect(restored.tasks()).toEqual([]);
    expect(database.enqueuePendingSend).toHaveBeenCalledTimes(1);
  });

  it('clears publication presentation on session invalidation', async () => {
    await outbox.enqueue(task);
    await outbox.confirmPublished({ threadId: 7, seq: 12, clientMessageId: 'cid' });
    lifecycle.invalidateSession();
    expect(outbox.published()).toEqual([]);
  });

  it('lets history retire only failed leftovers with a matching client message ID', () => {
    const rows: SendingTask[] = [
      { task, execution: { kind: 'message', phase: 'sending' } },
      { task: { ...task, clientMessageId: 'failed' }, execution: { kind: 'message', phase: 'failed' } },
    ];
    expect(failedMatchingIntentIds(rows, ['cid', 'failed', 'other'])).toEqual(['failed']);
  });
});
