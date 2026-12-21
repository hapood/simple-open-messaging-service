import type { NativeRecentTargets } from './recent-targets';
import { tauriInvoke } from './internal/native-ipc';

export const nativeRecentTargets: NativeRecentTargets = {
  read: (expectedSessionUuid) =>
    tauriInvoke('forward_recent_targets_read', { expectedSessionUuid }),
  remember: (expectedSessionUuid, threadIds) =>
    tauriInvoke('forward_recent_targets_remember', {
      expectedSessionUuid,
      threadIds,
    }),
};
