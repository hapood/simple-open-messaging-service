import type { PlatformBridge } from '../platform-bridge';
import {
  NativeEventTransport,
  type NativeEventCapability,
} from '../native-event.transport';
import { RustChannelSseTransport } from '../rust-channel-sse.transport';
import { WorkerSseTransport } from '../worker-sse.transport';
import type { RealtimeSink, RealtimeTransport } from '../realtime-transport';

export type RealtimeTransportFactory = (
  sink: RealtimeSink,
  sessionId: string | null,
) => RealtimeTransport;

/** Retain the live injected host, but capture its capability for each operation.
 * Construction is passive: only start() subscribes or opens a transport. */
export function createRealtimeTransportFactory(
  platform: Pick<PlatformBridge, 'kind'> & {
    readonly fcm: NativeEventCapability;
  },
): RealtimeTransportFactory {
  return (sink, sessionId) => {
    switch (platform.kind) {
      case 'android':
        return new NativeEventTransport(sink, sessionId, platform.fcm);
      case 'desktop':
        return new RustChannelSseTransport(sink);
      case 'browser':
        return new WorkerSseTransport(sink);
    }
  };
}
