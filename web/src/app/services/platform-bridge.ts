import type { NativeRecording } from './platform/recording';
import type { HttpStreamTransport } from '../../../../shared/http-stream';
import type { NativeRecentTargets } from './platform/recent-targets';
import type { NotificationHost } from './platform/notification-host';
import type { NativeSession } from './platform/native-session';
import { InjectionToken, inject, type Signal } from '@angular/core';
import type { Observable } from 'rxjs';
import type { KeyboardObservation } from './keyboard-observation';
export type {
  KeyboardObservation,
  NativeKeyboardObservation,
} from './keyboard-observation';
import type { ApplicationHost } from './platform/application';
import type { PlatformOrigin } from './platform/origin';
import type { PlatformMediaUrl } from './media-url';
import type { PlatformDiagnostics } from './platform/diagnostics';
import type { PlatformDesktopNotifications } from './platform/desktop-notifications';
import type { PlatformMediaCache } from './media-cache/media-cache';
import type { HistoryIntervalPlatform } from './history-interval';
import { bootstrapPlatform } from './platform/platform.factory';

export type LaunchThemeMode = 'system' | 'light' | 'dark';
export type LaunchUpdate =
  | { kind: 'theme'; mode: LaunchThemeMode }
  | { kind: 'ready' };

/** Renderer observations, not commands to create or close a native startup cover. */
export interface PlatformLaunch {
  report(update: LaunchUpdate): Promise<void>;
}

export interface PlatformShell {
  backgroundTask(): void;
  setSystemBarTheme(dark: boolean): void;
  setDebugLogging(enabled: boolean): void;
  getViewportSnapshot(): string;
  setImeVisible(visible: boolean, requestId: number): void;
  showComposer(contextJson: string): void;
  setComposerBounds(boundsJson: string): void;
  updateComposer(patchJson: string): void;
  acknowledgeComposerAction(actionId: number, accepted: boolean): void;
  hideComposer(contextId: number): void;
  clearWebViewCache(): void;
  getSafeInsets(): string;
}

export interface PlatformFcm {
  getPollingEnabled(): boolean;
  setPollingEnabled(enabled: boolean): void;
  getForegroundServiceEnabled(): boolean;
  setForegroundServiceEnabled(enabled: boolean): void;
  getNotificationPreviewMode(): string;
  setNotificationPreviewMode(mode: string): void;
  getNotificationAlertPolicy(): string;
  setNotificationAlertPolicy(policy: string): void;
  getNextPullTime(): number;
  requestFcmCheck(): void;
  getFcmStatus(): string;
  requestNotificationPermission(): void;
  openNotificationSettings(): void;
  getNotificationStatus(): string;
  getNotifPermRequested(): boolean;
  setSessionToken(token: string | null, sessionUuid: string): void;
  getSessionToken(): string | null;
  getLoginSessionId(): string | null;
  getToken(): string | null;
  requestToken(): void;
  getFirebaseConfig(): string | null;
  setFirebaseConfig(config: string | null): void;
  clearMessageNotifications(): void;
  getConnState(): string;
  replayHello(): void;
  retryNow(): void;
  forceReconnect(): void;
  preparePushRegistration(requestId: string, replace: boolean): void;
}

export interface PlatformShare {
  getPending(): string | null;
  acknowledge(id: string): boolean;
}

export interface PlatformMedia {
  save(
    requestId: string,
    mediaPath: string,
    filename: string,
    mimeType: string,
    taskId: string,
  ): string;
}

export interface PlatformUpload {
  pickPhotos(requestId: string): void;
  pickFile(requestId: string): void;
}

export interface PlatformCall {
  initiate(
    threadId: number,
    callSid: string,
    callType: 'AUDIO' | 'VIDEO',
    peerAccount: string,
    peerNamespaceId: number,
  ): void;
  accept(callSid: string): void;
  decline(callSid: string): void;
  cancel(callSid: string): void;
  end(callSid: string, reason?: string): void;
  setMuted(muted: boolean): void;
  upgradeToVideo(): void;
  switchCamera(): void;
  setCameraEnabled(enabled: boolean): void;
  setVideoRect(remote: string | null, self: string | null): void;
  setInAppFloat(shown: boolean, video: boolean): void;
  setSelfVideoPosition(x: number, y: number): void;
  swapVideo(): void;
  setSpeakerEnabled(enabled: boolean): void;
  getSnapshot(): string;
}

export interface PlatformVideo {
  open(streamUrl: string, digest: string): void;
}

export type PlatformKind = 'android' | 'desktop' | 'browser';

export interface PlatformMediaSave {
  path: string;
  filename: string;
  mimeType?: string;
}

/** Host-scoped bottom coverage observations, with a derived integer inset facade. */
export interface PlatformKeyboard {
  /** Latest known geometry once per subscription, then every live observation without coalescing. */
  readonly observations: Observable<KeyboardObservation>;
  /** Latest host-scoped bottom occlusion in integer CSS px. */
  readonly inset: Signal<number>;
  /** Ask the host to show or hide its keyboard. Hosts whose keyboard the page cannot command reject it. */
  setVisible(visible: boolean, requestId: number): void;
  /** Observe the keyboard. Idempotent; {@link stop} releases what {@link start} installed. */
  start(): void;
  stop(): void;
}

export interface LocalVideoStream {
  streamUrl: string;
}

export interface StoredLogin {
  token: string;
  sessionUuid: string;
}

export interface PlatformBridge {
  readonly clipboard: { writeText(text: string): Promise<void> };
  readonly recording: NativeRecording;
  readonly httpStream: HttpStreamTransport;
  readonly nativeSession: NativeSession;
  readonly nativeRecentTargets: NativeRecentTargets;
  readonly notificationHost: NotificationHost;
  readonly launch: PlatformLaunch;
  readonly origin: PlatformOrigin;
  readonly application: ApplicationHost;
  readonly mediaUrl: PlatformMediaUrl;
  readonly mediaCache: PlatformMediaCache;
  readonly diagnostics: PlatformDiagnostics;
  readonly desktopNotifications: PlatformDesktopNotifications;
  /** Host selected by the factory for this read; callers never sniff the user agent. */
  readonly kind: PlatformKind;
  /** Login client identity controls the server's default trust and session lifetime. */
  sessionClient(): 'app' | 'web' | 'desktop';
  /** Explicit exit, not root Back. Browser hosts reject this command. */
  exitApplication(): Promise<void>;
  openExternalUrl(url: string): Promise<void>;
  /** Android-only loopback route; null means the path is not a video CAS identity. */
  createLocalVideoStream(path: string): Promise<LocalVideoStream | null>;
  /** Unconsumed Back at an admitted Home. Android backgrounds; desktop and web do not. */
  rootBack(): void;
  persistKeepToken(token: string, sessionUuid: string): Promise<void>;
  readStoredLogin(): Promise<StoredLogin | null>;
  clearStoredToken(sessionUuid: string): Promise<void>;
  clearSessionNotifications(): Promise<void>;
  saveMedia(request: PlatformMediaSave, taskId: string): Promise<string | null>;
  readonly shell: PlatformShell;
  readonly fcm: PlatformFcm;
  readonly share: PlatformShare;
  readonly media: PlatformMedia;
  readonly upload: PlatformUpload;
  readonly call: PlatformCall;
  readonly video: PlatformVideo;
  readonly keyboard: PlatformKeyboard;
  readonly historyInterval: HistoryIntervalPlatform;
}

/** Android status-bar insets before first paint; other hosts keep the CSS default. */
export function applySafeInsets(platform: PlatformBridge): void {
  if (typeof document === 'undefined' || platform.kind !== 'android') return;
  const snapshot = platform.shell.getSafeInsets();
  try {
    const { top, bottom } = JSON.parse(snapshot) as {
      top: number;
      bottom: number;
    };
    const root = document.documentElement;
    root.style.setProperty('--soms-safe-top', `${top}px`);
    root.style.setProperty('--soms-safe-bottom', `${bottom}px`);
  } catch {
    // Malformed presentation data keeps the CSS default; missing native ports fail above.
  }
}

/** Observe the keyboard before bootstrap so the first native height is never missed. Idempotent. */
export function installKeyboardSource(platform: PlatformBridge): void {
  platform.keyboard.start();
}

export const PLATFORM = new InjectionToken<PlatformBridge>('PlatformBridge', {
  providedIn: 'root',
  factory: bootstrapPlatform,
});

export function injectPlatform(): PlatformBridge {
  return inject(PLATFORM);
}
