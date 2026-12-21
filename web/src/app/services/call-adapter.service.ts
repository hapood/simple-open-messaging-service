import { DestroyRef, inject, Injectable } from '@angular/core';
import { injectPlatform } from './platform-bridge';
import { PLATFORM_PROVIDERS } from './platform/platform-providers';
import type {
  CallAdapter,
  CallSnapshot,
  CallSnapshotListener,
  CallSignalPayload,
} from './call-adapter';

/**
 * The single app-wide call-command surface. Selects ONE adapter by platform at construction (mirrors how
 * WebsocketService selects its transport) and delegates. Call sites inject this, never a concrete adapter.
 *
 * `supported` enables call controls on Android and WebRTC-capable browser/desktop hosts.
 * The unsupported adapter rejects commands in other environments.
 */
@Injectable({ providedIn: 'root' })
export class CallAdapterService {
  private readonly platform = injectPlatform();
  private readonly adapter: CallAdapter;

  /** WebRTC is native-owned on Android and renderer-owned in capable browser/desktop builds. */
  readonly supported: boolean;
  /** Both native and renderer-owned adapters support video when calling is available. */
  readonly videoSupported: boolean;
  /** Browser/desktop video needs an HTMLVideoElement first-frame gate; Android renders into native surfaces. */
  readonly rendererOwnsVideo: boolean;

  constructor() {
    const choice = inject(PLATFORM_PROVIDERS).callAdapterChoice();
    this.adapter = choice.adapter;
    inject(DestroyRef).onDestroy(() =>
      this.adapter.setSnapshotListener(undefined),
    );
    this.supported = choice.supported;
    this.videoSupported = choice.videoSupported;
    this.rendererOwnsVideo = choice.rendererOwnsVideo;
  }

  setSnapshotListener(listener?: CallSnapshotListener): void {
    this.adapter.setSnapshotListener(listener);
  }

  initiate(
    threadId: number,
    callSid: string,
    callType: 'AUDIO' | 'VIDEO',
    peerAccount: string,
    peerNamespaceId: number,
  ): void {
    this.adapter.initiate(
      threadId,
      callSid,
      callType,
      peerAccount,
      peerNamespaceId,
    );
  }
  accept(callSid: string): void {
    this.adapter.accept(callSid);
  }
  decline(callSid: string): void {
    this.adapter.decline(callSid);
  }
  cancel(callSid: string): void {
    this.adapter.cancel(callSid);
  }
  end(callSid: string, reason?: string): void {
    this.adapter.end(callSid, reason);
  }
  setMuted(muted: boolean): void {
    this.adapter.setMuted(muted);
  }
  setSpeakerEnabled(enabled: boolean): void {
    this.platform.call.setSpeakerEnabled(enabled);
  }
  upgradeToVideo(): void {
    this.adapter.upgradeToVideo();
  }
  switchCamera(): void {
    this.adapter.switchCamera();
  }
  setCameraEnabled(enabled: boolean): void {
    this.adapter.setCameraEnabled(enabled);
  }
  setVideoRect(remote: string | null, self: string | null): void {
    this.adapter.setVideoRect(remote, self);
  }
  setVideoElements(
    remote: HTMLVideoElement | null,
    self: HTMLVideoElement | null,
  ): void {
    this.adapter.setVideoElements(remote, self);
  }
  setSelfVideoPosition(x: number, y: number): void {
    this.adapter.setSelfVideoPosition(x, y);
  }
  swapVideo(): void {
    this.adapter.swapVideo();
  }
  snapshot(): CallSnapshot {
    return this.adapter.snapshot();
  }
  onIncoming(snapshot: CallSnapshot): void {
    void this.adapter.onIncoming(snapshot);
  }
  handleSignal(signal: CallSignalPayload): void {
    void this.adapter.handleSignal(signal);
  }
  applyLifecycle(snapshot: CallSnapshot): void {
    this.adapter.applyLifecycle(snapshot);
  }
}
