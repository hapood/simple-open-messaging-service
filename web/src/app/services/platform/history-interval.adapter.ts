import { requireNativeChannel, tauriInvoke } from './internal/native-ipc';
import {
  nativeGapInterval,
  type HistoryIntervalPlatform,
  type NativeIntervalEvent,
} from '../history-interval';

export const nativeHistoryInterval: HistoryIntervalPlatform = {
  observe: (bounds, signal, userId) =>
    nativeGapInterval(
      bounds,
      signal,
      (receive) => {
        try {
          const Channel = requireNativeChannel();
          const events = new Channel<NativeIntervalEvent>(receive);
          return tauriInvoke<string>(
            'native_message_history_interval_observe',
            {
              userId,
              threadId: bounds.threadId,
              left: bounds.left,
              right: bounds.right,
              events,
            },
          );
        } catch (error) {
          return Promise.reject(error);
        }
      },
      (requestId) =>
        tauriInvoke('native_message_history_cancel', { requestId }),
    ),
};
