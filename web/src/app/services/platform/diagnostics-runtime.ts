import { tauriInvoke } from './internal/native-ipc';
import type {
  NativeLogSource,
  NativeLogTail,
  PlatformDiagnostics,
} from './diagnostics';
import { UnsupportedCapabilityError } from './unsupported-capability-error';

export const browserDiagnostics: PlatformDiagnostics = {
  sources: [],
  async setLogging() {
    throw new UnsupportedCapabilityError('diagnostics.setLogging');
  },
  async readLog() {
    throw new UnsupportedCapabilityError('diagnostics.readLog');
  },
  async upload() {
    throw new UnsupportedCapabilityError('diagnostics.upload');
  },
};

export function createNativeDiagnostics(
  sources: readonly NativeLogSource[],
): PlatformDiagnostics {
  return {
    sources,
    setLogging: (enabled) => tauriInvoke('set_debug_logging', { enabled }),
    async readLog(source, tailLines) {
      if (!sources.includes(source))
        throw new UnsupportedCapabilityError(`diagnostics.readLog.${source}`);
      return tauriInvoke<NativeLogTail>('read_native_log', {
        source,
        tailLines,
      });
    },
    upload: (manifest) =>
      tauriInvoke<number>('report_diagnostics', { manifest }),
  };
}
