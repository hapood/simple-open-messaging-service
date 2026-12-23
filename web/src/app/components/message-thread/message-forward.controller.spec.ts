import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { NEVER, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { BusinessCode } from '../../services/biz-code';
import { DialogService } from '../../services/dialog.service';
import { PopupType } from '../../services/dialog-contracts';
import { MsgService } from '../../services/message.service';
import { ToastService } from '../../services/toast.service';
import type { ForwardDialogResult } from '../forward-dialog/forward-dialog.component';
import { MessageForwardController } from './message-forward.controller';

function setup(seqs: number[], code: number = BusinessCode.OK, mode: ForwardDialogResult['mode'] = 'HISTORY') {
  const owner = new AbortController();
  const targets = {
    threadId: 8,
    seqs,
    signal: owner.signal,
    tombs: NEVER,
    read: async () => [],
  };
  const sendForward = vi.fn(
    (params: Parameters<MsgService['sendForward']>[0]) =>
      of({ code, message: 'response', data: params.threadId }),
  );
  const popupDlg = vi.fn(
    (
      _type: PopupType,
      _data: unknown,
      confirm: (result: ForwardDialogResult) => void,
    ) => confirm,
  );
  const toast = { info: vi.fn(), warn: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      { provide: MsgService, useValue: { sendForward } },
      { provide: DialogService, useValue: { popupDlg } },
      { provide: ToastService, useValue: toast },
      {
        provide: TranslocoService,
        useValue: { translate: (key: string) => key },
      },
    ],
  });
  let id = 0;
  const controller = new MessageForwardController(
    TestBed.inject(MsgService),
    TestBed.inject(DialogService),
    TestBed.inject(ToastService),
    TestBed.inject(TranslocoService),
    () => `id-${++id}`,
  );
  const completed = vi.fn();
  controller.open(targets, mode, 'group', completed);
  expect(popupDlg).toHaveBeenCalledWith(
    PopupType.FORWARD,
    { kind: mode === 'DIRECT' ? 'DIRECT_FORWARD' : 'HISTORY_FORWARD', recordKind: 'group', targets },
    expect.any(Function),
  );
  const confirm = popupDlg.mock.calls[0][2];
  return { confirm, sendForward, owner, completed, toast };
}

describe('forward mode is independent of source count', () => {
  it.each([
    { mode: 'DIRECT', seqs: [4], batches: [[4]] },
    { mode: 'DIRECT', seqs: [4, 5], batches: [[4], [5]] },
    { mode: 'HISTORY', seqs: [4], batches: [[4]] },
    { mode: 'HISTORY', seqs: [4, 5], batches: [[4, 5]] },
  ] as const)('submits $mode for $seqs', async ({ mode, seqs, batches }) => {
    const { confirm, sendForward, completed } = setup([...seqs], BusinessCode.OK, mode);
    confirm({ mode, threadIds: [9], sourceSeqs: seqs, messages: [] });
    await vi.waitFor(() => expect(completed).toHaveBeenCalledOnce());
    expect(sendForward.mock.calls.map(([request]) => request)).toEqual(
      batches.map((batch, i) => ({
        mode,
        threadId: 9,
        sourceMessages: batch.map((seq) => ({ threadId: 8, seq })),
        clientMessageId: `id-${i + 1}`,
      })),
    );
  });
  it('submits only surviving seqs and preserves history mode', () => {
    const { confirm, sendForward } = setup([4, 5]);
    confirm({ mode: 'HISTORY', threadIds: [9], sourceSeqs: [5], messages: [] });
    expect(sendForward).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'HISTORY',
        sourceMessages: [{ threadId: 8, seq: 5 }],
      }),
    );
  });
  it('rejects stale confirmation after binding abort', () => {
    const { confirm, sendForward, owner } = setup([4]);
    owner.abort();
    confirm({ mode: 'DIRECT', threadIds: [9], sourceSeqs: [4], messages: [] });
    expect(sendForward).not.toHaveBeenCalled();
  });
  it.each([
    BusinessCode.FRIEND_NOT_FOUND,
    BusinessCode.GROUP_DISSOLVED,
    BusinessCode.FORWARD_INVALID_BUNDLE,
  ])('reports refusal %s without clearing selection', async (code) => {
    const { confirm, completed, toast } = setup([4], code);
    confirm({ mode: 'DIRECT', threadIds: [9], sourceSeqs: [4], messages: [] });
    await vi.waitFor(() => expect(toast.warn).toHaveBeenCalledOnce());
    expect(completed).not.toHaveBeenCalled();
  });
});
