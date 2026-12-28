import { uuid } from '../lib/uuid';
import { listenEvent, tauriInvoke } from './platform/internal/native-ipc';
import { RealtimeTransport, type RealtimeCallbacks, type ConnectionState, type StandardMessage } from './realtime-transport';

type RendererBinding = { loginSessionId: string; attachmentId: string };

type Delivery = RendererBinding & (
  | { kind: 'state'; state: ConnectionState }
  | ({ kind: 'event' } & StandardMessage)
  | { kind: 'reconnect-in'; milliseconds: number }
  | { kind: 'reconnect' }
  | { kind: 'force-logout'; reason: string | null }
);

/** One renderer subscription. Detaching never stops native session work. */
export class RustChannelSseTransport extends RealtimeTransport {
  private binding?: RendererBinding;
  private unlisten?: () => void;
  constructor(callbacks: RealtimeCallbacks, private readonly loginSessionId: string, private readonly desktop: boolean) {
    super(callbacks);
  }

  start(): void {
    if (this.binding) return;
    const binding = { loginSessionId: this.loginSessionId, attachmentId: uuid() };
    this.binding = binding;
    void this.attach(binding).catch(error => {
      if (this.binding !== binding) return;
      this.stop();
      this.callbacks.onState('closed');
      console.warn('[realtime] renderer attach failed', error);
    });
  }

  private async attach(binding: RendererBinding): Promise<void> {
    const stop = await listenEvent<Delivery>('soms-realtime', ({ payload }) => {
      if (this.binding !== binding || payload.loginSessionId !== binding.loginSessionId ||
          payload.attachmentId !== binding.attachmentId) return;
      switch (payload.kind) {
        case 'event': this.callbacks.onEvent(payload); break;
        case 'state': this.callbacks.onState(payload.state); break;
        case 'reconnect': this.callbacks.onReconnect(); break;
        case 'reconnect-in': this.callbacks.onReconnectIn(payload.milliseconds); break;
        case 'force-logout': this.callbacks.onForceLogout(payload.reason ?? undefined); break;
      }
    });
    if (this.binding !== binding) return stop();
    this.unlisten = stop;
    await tauriInvoke('realtime_attach', binding);
    if (this.binding !== binding) return this.detach(binding);
    if (this.desktop) {
      window.addEventListener('online', this.network);
      window.addEventListener('offline', this.network);
      this.network();
    }
  }

  private readonly network = () => {
    if (this.binding) void tauriInvoke('realtime_network', { ...this.binding, online: navigator.onLine }).catch(() => {});
  };

  override retryNow(): void {
    if (this.binding) void tauriInvoke('realtime_retry', this.binding).catch(() => {});
    else this.start();
  }

  private detach(binding: RendererBinding): Promise<void> {
    return tauriInvoke<void>('realtime_detach', binding).catch(() => {});
  }

  stop(): void {
    const binding = this.binding;
    this.binding = undefined;
    if (!binding || !this.unlisten) return;
    window.removeEventListener('online', this.network);
    window.removeEventListener('offline', this.network);
    this.unlisten();
    this.unlisten = undefined;
    void this.detach(binding);
  }
}
