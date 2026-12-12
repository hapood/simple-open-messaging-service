import { TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import { BusinessCode, translateBizResult } from '../../services/biz-code';
import { PopupType } from '../../services/dialog-contracts';
import { DialogService } from '../../services/dialog.service';
import type { StandardResponse } from '../../services/model';
import { ToastService } from '../../services/toast.service';
import type { ForwardDialogResult } from '../forward-dialog/forward-dialog.component';
import type { MsgService } from '../../services/message.service';

/** Coordinates the forward dialog and fan-out requests independently of thread rendering. */
export class MessageForwardController {
  constructor(
    private readonly messages: MsgService,
    private readonly route: DialogService,
    private readonly toast: ToastService,
    private readonly transloco: TranslocoService,
    private readonly newClientMessageId: () => string,
  ) {}

  open(
    selections: ReadonlyMap<number, boolean>,
    mode: 'DIRECT' | 'HISTORY',
    sourceThreadId: number,
    recordKind: 'group' | 'chat',
    onComplete: () => void,
  ): void {
    // TODO: Forward UI queries raw targets through the source and generates its
    // own summaries. Before sending, use its current tomb-filtered source coords,
    // not this initial selection snapshot or preview object IDs. Wire that result
    // contract together with the explicit-seq backend/source query capability.
    // Forward submission must reject the whole request if any source seq no longer
    // exists; never silently skip it or report partial success within one request.
    // UI tomb filtering cannot replace authoritative backend validation at send time.
    // Fan-out to separate destination requests remains a separate outcome boundary.
    const seqs = [...selections.keys()].sort((a, b) => a - b);
    if (!seqs.length) return;
    const sourceMessages = seqs.map((seq) => ({ threadId: sourceThreadId, seq }));
    this.route.popupDlg(
      PopupType.FORWARD,
      {
        sourceMessages,
        kind: mode === 'DIRECT' ? 'DIRECT_FORWARD' : 'HISTORY_FORWARD',
        recordKind,
      },
      (result) => {
        if (result)
          void this.send(result, sourceThreadId, seqs).then((completed) => {
            if (completed) onComplete();
          });
      },
    );
  }

  private async send(
    result: ForwardDialogResult,
    sourceThreadId: number,
    seqs: readonly number[],
  ): Promise<boolean> {
    const outcomes = await Promise.all(
      result.threadIds.map(async (threadId) => {
        const batches =
          result.mode === 'DIRECT'
            ? seqs.map((seq) => [seq])
            : [seqs];
        const responses = [] as StandardResponse<unknown>[];
        let transportFailed = false;
        for (const batch of batches) {
          try {
            const response = await firstValueFrom(
              this.messages.sendForward({
                threadId,
                sourceMessages: batch.map((seq) => ({
                  threadId: sourceThreadId,
                  seq,
                })),
                mode: result.mode,
                clientMessageId: this.newClientMessageId(),
              }),
            );
            responses.push(response);
          } catch {
            transportFailed = true;
          }
        }
        return {
          ok:
            !transportFailed &&
            responses.length === batches.length &&
            responses.every((response) => response.code === BusinessCode.OK),
          response: responses.find(
            (response) => response.code !== BusinessCode.OK,
          ),
        };
      }),
    );
    const sent = outcomes.filter((outcome) => outcome.ok).length;
    if (sent === outcomes.length) {
      this.toast.info(
        this.transloco.translate('forward.sent', { count: sent }),
      );
      return true;
    }
    if (sent > 0) {
      this.toast.warn(
        this.transloco.translate('forward.partiallySent', {
          sent,
          total: outcomes.length,
        }),
      );
      return true;
    }
    const businessFailure = outcomes.find(
      (outcome) => outcome.response,
    )?.response;
    this.toast.warn(
      businessFailure
        ? translateBizResult(businessFailure, this.transloco)
        : this.transloco.translate('forward.sendFailed'),
    );
    return false;
  }
}
