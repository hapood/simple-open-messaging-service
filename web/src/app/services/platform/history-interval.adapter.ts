import { requireNativeChannel, tauriInvoke } from './internal/native-ipc';
import {
  nativeGapInterval,
  type GapInterval,
  type HistoryIntervalPlatform,
  type NativeIntervalEvent,
  type OriginTarget,
} from '../history-interval';

function observe(
  target: GapInterval | OriginTarget,
  signal: AbortSignal,
  userId: number,
) {
  return nativeGapInterval(
    target,
    signal,
    (receive) => {
      try {
        const Channel = requireNativeChannel();
        const events = new Channel<NativeIntervalEvent>(receive);
        const args = { userId, threadId: target.threadId, events };
        return 'originSeq' in target
          ? tauriInvoke<string>('native_message_quote_origin_observe', {
              ...args,
              namespaceId: target.namespaceId,
              originSeq: target.originSeq,
            })
          : tauriInvoke<string>('native_message_history_interval_observe', {
              ...args,
              left: target.left,
              right: target.right,
            });
      } catch (error) {
        return Promise.reject(error);
      }
    },
    (requestId) => tauriInvoke('native_message_history_cancel', { requestId }),
  );
}

export const nativeHistoryInterval: HistoryIntervalPlatform = {
  observe,
  observeOrigin: observe,
};
