import type { PlatformCall } from './platform-bridge';
import { UnsupportedCapabilityError } from './platform/unsupported-capability-error';

/** The UI phase of a 1:1 call, combining lifecycle and media state. `idle` = no live call. */
export type CallPhase =
  | 'idle'
  | 'starting'
  | 'calling'
  | 'ringing'
  | 'incoming'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'ended';

export type CallTerminalReason =
  | 'declined'
  | 'busy'
  | 'unreachable'
  | 'missed'
  | 'timeout'
  | 'failed'
  | 'cancelled'
  | 'completed';

/** Shared call presentation from the selected adapter. Android forwards the Rust-owned snapshot
 *  through its native bridge; peer display info may also arrive through CALL_EVENT SSE frames. */
export interface CallSnapshot {
  phase: CallPhase;
  callSid: string | null;
  threadId: number;
  peerUserId: number;
  callType: 'AUDIO' | 'VIDEO';
  /** true = this side placed the call (caller); false = rung (callee). */
  isCaller: boolean;
  /** The last advisory media state from the PC (new/gathering/connecting/connected/disconnected/failed). */
  mediaState: string;
  /** Connect epoch-ms (0 until connected) — authoritative value comes from the callee's /calls/connected. */
  startedAt: number;
  muted: boolean;
  /** Whether call audio is explicitly routed to the built-in speaker. */
  speakerEnabled: boolean;
  /** Whether this side is currently capturing/sending camera video. Turning it off never downgrades a
   *  VIDEO call back to AUDIO; it only pauses the local video track. */
  cameraEnabled: boolean;
  /** Whether the peer currently has a camera track enabled. Used to render an intentional avatar state
   *  instead of making a missing remote frame look like a broken black screen. */
  remoteCameraEnabled: boolean;
  /** AUDIO→VIDEO is the only media-type transition. `upgrading` keeps the audio UI stable while camera
   *  permission + SDP renegotiation run; `failed` leaves the audio call intact and allows retry. */
  videoUpgradeState: 'idle' | 'upgrading' | 'failed';
  /** Self↔peer swapped (tap the PiP): true = local camera full-bleed, peer in the PiP. In the snapshot so a
   *  WebView recreate mid-call re-derives the swap state (native owns it; the UI is disposable chrome). */
  swapped: boolean;
  /** Peer display info from the adapter snapshot or CALL_EVENT{incoming}. */
  peerName: string;
  peerAvatar: string;
  /** A finer WebRTC-negotiation step CODE ("offer-sent" / "answer-received" / …) from the native FSM — a
   *  stable code the call UI localizes via the `call` i18n namespace (never display text). Shown when non-empty
   *  (more detail than {@link phase}). */
  step: string;
  /** Present only while the UI briefly holds an ended call on screen before returning to idle. */
  terminalReason: CallTerminalReason | null;
}

/** The no-call snapshot (the callState seed). */
export const IDLE_CALL: CallSnapshot = {
  phase: 'idle',
  callSid: null,
  threadId: 0,
  peerUserId: 0,
  callType: 'AUDIO',
  isCaller: false,
  mediaState: 'new',
  startedAt: 0,
  muted: false,
  speakerEnabled: false,
  cameraEnabled: false,
  remoteCameraEnabled: false,
  videoUpgradeState: 'idle',
  swapped: false,
  peerName: '',
  peerAvatar: '',
  step: '',
  terminalReason: null,
};

/** A call state update. A renderer-owned snapshot is complete; the native runtime may omit fields it does
 *  not own, which then keep their current value. Every host delivers through the same listener. */
export type CallSnapshotUpdate = Partial<CallSnapshot> &
  Pick<CallSnapshot, 'phase'>;
export type CallSnapshotListener = (snapshot: CallSnapshotUpdate) => void;
export type CallSignalPayload = {
  id: string;
  callSid: string;
  fromUserId: number | null;
  payload: string;
} & (
  | { kind: 'answer'; inReplyTo: string }
  | { kind: 'offer' | 'ice' | 'video-state'; inReplyTo?: never }
);

/**
 * The call command adapter hides platform differences. Android delegates commands through
 * the injected call bridge to the Rust-owned lifecycle; Kotlin adapts platform media and OS capabilities.
 * Capable browser/desktop hosts use {@link WebCallAdapter}. Hosts without either implementation
 * use {@link UnsupportedCallAdapter}, and the UI hides the call controls.
 *
 * The EVENT direction is separate: CALL_EVENT/CALL_SIGNAL ride the existing `window.__SOMS_EVENT__` SSE
 * channel, and call state snapshots reach {@link CallEventService} through the selected adapter's snapshot
 * listener on every host.
 */
export abstract class CallAdapter {
  abstract setSnapshotListener(listener?: CallSnapshotListener): void;
  /** Caller begins a call. Native presentation resolves the selected profile from the thread identity. */
  abstract initiate(
    threadId: number,
    callSid: string,
    callType: 'AUDIO' | 'VIDEO',
    peerAccount: string,
    peerNamespaceId: number,
  ): void;
  /** Callee accepts the incoming ring (POST /calls/accept + createAnswer natively). */
  abstract accept(callSid: string): void;
  abstract decline(callSid: string): void;
  abstract cancel(callSid: string): void;
  /** Either party hangs up (POST /calls/end; `reason` ∈ completed|timeout|failed). */
  abstract end(callSid: string, reason?: string): void;
  /** Mute/unmute the local mic. */
  abstract setMuted(muted: boolean): void;
  /** Upgrade an established AUDIO call to VIDEO. The transition is one-way for the call lifetime. */
  abstract upgradeToVideo(): void;
  /** Toggle the capture between front (self-view) + back cameras (WhatsApp/FaceTime). AUDIO call: no-op. */
  abstract switchCamera(): void;
  /** Camera on/off (mute video, keep audio). */
  abstract setCameraEnabled(enabled: boolean): void;
  /** Report the remote + self video "hole" rects (JSON `{x,y,w,h}` CSS px) so native positions its surface
   *  overlays; nulls hide the surfaces. */
  abstract setVideoRect(remote: string | null, self: string | null): void;
  /** Browser media elements for renderer-owned video. Native adapters ignore these and use surface rects. */
  abstract setVideoElements(
    remote: HTMLVideoElement | null,
    self: HTMLVideoElement | null,
  ): void;
  /** High-frequency self-view drag position in absolute CSS px; native applies translation only. */
  abstract setSelfVideoPosition(x: number, y: number): void;
  /** Swap which video is full-bleed vs PiP (tap the self PiP) — the local camera ↔ the peer's swap renderers
   *  (mirrors follow). No-op on an AUDIO call. */
  abstract swapVideo(): void;
  /** Synchronous snapshot of the live call (re-derive on boot / WebView reclaim). */
  abstract snapshot(): CallSnapshot;
  abstract onIncoming(snapshot: CallSnapshot): void | Promise<void>;
  abstract handleSignal(signal: CallSignalPayload): void | Promise<void>;
  abstract applyLifecycle(snapshot: CallSnapshot): void;
}

/** Android: delegates to the injected call bridge. A missing bridge throws; it is not optional. */
export class AndroidCallAdapter extends CallAdapter {
  private listener?: CallSnapshotListener;

  constructor(private readonly call: PlatformCall) {
    super();
  }
  setSnapshotListener(listener?: CallSnapshotListener): void {
    // The native runtime pushes Rust-owned snapshots through this page hook. It forwards to the listener
    // every host shares and is never removed: Kotlin calls it for the WebView's whole lifetime.
    this.listener = listener;
    if (listener || !window.__SOMS_CALL_EVENT__) {
      window.__SOMS_CALL_EVENT__ = (snapshot) => this.listener?.(snapshot);
    }
  }
  initiate(
    threadId: number,
    callSid: string,
    callType: 'AUDIO' | 'VIDEO',
    peerAccount: string,
    peerNamespaceId: number,
  ): void {
    this.call.initiate(
      threadId,
      callSid,
      callType,
      peerAccount,
      peerNamespaceId,
    );
  }
  accept(callSid: string): void {
    this.call.accept(callSid);
  }
  decline(callSid: string): void {
    this.call.decline(callSid);
  }
  cancel(callSid: string): void {
    this.call.cancel(callSid);
  }
  end(callSid: string, reason?: string): void {
    this.call.end(callSid, reason);
  }
  setMuted(muted: boolean): void {
    this.call.setMuted(muted);
  }
  upgradeToVideo(): void {
    this.call.upgradeToVideo();
  }
  switchCamera(): void {
    this.call.switchCamera();
  }
  setCameraEnabled(enabled: boolean): void {
    this.call.setCameraEnabled(enabled);
  }
  setVideoRect(remote: string | null, self: string | null): void {
    this.call.setVideoRect(remote, self);
  }
  setVideoElements(): void {}
  setSelfVideoPosition(x: number, y: number): void {
    this.call.setSelfVideoPosition(x, y);
  }
  swapVideo(): void {
    this.call.swapVideo();
  }
  snapshot(): CallSnapshot {
    // Merge the native JSON over the idle defaults so a partial/older snapshot can't drop required fields.
    const raw = this.call.getSnapshot();
    try {
      const parsed = JSON.parse(raw) as Partial<CallSnapshot>;
      return {
        ...IDLE_CALL,
        ...parsed,
      };
    } catch {
      return { ...IDLE_CALL };
    }
  }
  onIncoming(): void {}
  handleSignal(): void {}
  applyLifecycle(): void {}
}

/** Hosts without calling expose an idle snapshot but reject explicit commands. */
export class UnsupportedCallAdapter extends CallAdapter {
  private unsupported(command: string): never {
    throw new UnsupportedCapabilityError(`call.${command}`);
  }
  setSnapshotListener(): void {}
  initiate(): void {
    this.unsupported('initiate');
  }
  accept(): void {
    this.unsupported('accept');
  }
  decline(): void {
    this.unsupported('decline');
  }
  cancel(): void {
    this.unsupported('cancel');
  }
  end(): void {
    this.unsupported('end');
  }
  setMuted(): void {
    this.unsupported('setMuted');
  }
  upgradeToVideo(): void {
    this.unsupported('upgradeToVideo');
  }
  switchCamera(): void {
    this.unsupported('switchCamera');
  }
  setCameraEnabled(): void {
    this.unsupported('setCameraEnabled');
  }
  setVideoRect(): void {
    this.unsupported('setVideoRect');
  }
  setVideoElements(): void {
    this.unsupported('setVideoElements');
  }
  setSelfVideoPosition(): void {
    this.unsupported('setSelfVideoPosition');
  }
  swapVideo(): void {
    this.unsupported('swapVideo');
  }
  snapshot(): CallSnapshot {
    return { ...IDLE_CALL };
  }
  onIncoming(): void {}
  handleSignal(): void {}
  applyLifecycle(): void {}
}

export interface CallAdapterChoice {
  adapter: CallAdapter;
  supported: boolean;
  videoSupported: boolean;
  rendererOwnsVideo: boolean;
}
