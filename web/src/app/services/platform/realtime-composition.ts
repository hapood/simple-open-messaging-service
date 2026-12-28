import type { PlatformBridge } from '../platform-bridge';
import { RustChannelSseTransport } from '../rust-channel-sse.transport';
import { WorkerSseTransport } from '../worker-sse.transport';
import type { RealtimeCallbacks, RealtimeTransport } from '../realtime-transport';

export type RealtimeTransportFactory = (
  callbacks: RealtimeCallbacks,
  sessionId: string,
) => RealtimeTransport;

/** Retain the live injected host, but capture its capability for each operation.
 * Construction is passive: only start() subscribes or opens a transport. */
export function createRealtimeTransportFactory(
  platform: Pick<PlatformBridge, 'kind'>,
): RealtimeTransportFactory {
  return (callbacks, sessionId) => {
    switch (platform.kind) {
      case 'android':
      case 'desktop':
        return new RustChannelSseTransport(callbacks, sessionId, platform.kind === 'desktop');
      case 'browser':
        return new WorkerSseTransport(callbacks);
    }
  };
}
