import { nativeHistoryInterval } from './history-interval.adapter';
import type { NativeRecording, NativeVoiceReady } from './recording';
import { consumeHttpStream } from '../../../../../shared/http-stream';
import { nativeHttpStream } from '../http-stream';
import type { NativeRecentTargets } from './recent-targets';
import { nativeRecentTargets } from './recent-targets.adapter';
import type { NotificationHost } from './notification-host';
import { nativeNotificationHost } from './notification-host.adapter';
import { nativeSession } from './native-session.adapter';
import type { NativeSession } from './native-session';
import { signal } from '@angular/core';
import {
  desktopNotifications,
  unsupportedDesktopNotifications,
} from './desktop-notifications-runtime';
import {
  browserDiagnostics,
  createNativeDiagnostics,
} from './diagnostics-runtime';
import { browserMediaCache, createNativeMediaCache } from '../media-cache/media-cache-runtime';
import { Subject, Observable } from 'rxjs';
import {
  isNativeKeyboardObservation,
  type KeyboardObservation,
  type NativeKeyboardObservation,
} from '../keyboard-observation';
import { videoCasDigest } from '../video/video-cas';
import { UnsupportedCapabilityError } from './unsupported-capability-error';
import { browserApplication, nativeApplication } from './application-runtime';
import { BrowserOrigin, NativeOrigin } from './origin-runtime';
import { isAndroidNative, isTauri } from './internal/host-detection';
import {
  tauriInvoke,
  listenEvent,
  requireNativeBridge,
  MissingNativeBridgeError,
} from './internal/native-ipc';
import { createMediaUrl, type PlatformMediaUrl } from '../media-url';
import {
  browserHistoryInterval,
} from '../history-interval';
import type {
  PlatformBridge,
  PlatformLaunch,
  PlatformShell,
  PlatformFcm,
  PlatformShare,
  PlatformMedia,
  PlatformUpload,
  PlatformCall,
  PlatformVideo,
  PlatformKeyboard,
  PlatformMediaSave,
  LocalVideoStream,
  StoredLogin,
} from '../platform-bridge';
function clampPx(px: number): number {
  return Math.max(0, Math.trunc(px));
}

/** Keyboard occlusion from a visible viewport height — the one derivation every host shares. */
abstract class ViewportKeyboard implements PlatformKeyboard {
  private readonly events = new Subject<KeyboardObservation>();
  /** One latest fact at attachment, then lossless live updates. No synthetic zero before measurement. */
  readonly observations = new Observable<KeyboardObservation>((subscriber) => {
    const subscription = this.events.subscribe(subscriber);
    const current = this.previous;
    if (current) subscriber.next({ ...current, estimatedVelocity: null });
    return subscription;
  });
  private previous: KeyboardObservation | null = null;
  protected publish(value: NativeKeyboardObservation): void {
    const previous = this.previous;
    const dt =
      previous && previous.source === value.source
        ? value.timestamp - previous.timestamp
        : 0;
    const delta = previous
      ? value.bottomOcclusion - previous.bottomOcclusion
      : 0;
    const velocity = dt > 0 ? delta / dt : null;
    const observation: KeyboardObservation = {
      ...value,
      estimatedVelocity: velocity,
    };
    this.previous = observation;
    this.insetState.set(clampPx(value.bottomOcclusion));
    this.events.next(observation);
  }
  protected readonly insetState = signal(0);
  readonly inset = this.insetState.asReadonly();
  private started = false;

  start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;
    this.previous = null;
    this.insetState.set(0);
    try {
      this.observe();
    } catch (error) {
      this.started = false;
      throw error;
    }
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.release();
  }

  setVisible(_visible: boolean, _requestId: number): void {
    unsupported('keyboard.setVisible');
  }

  protected abstract observe(): void;
  protected release(): void {}
}

/** Browser-backed hosts rely on their viewport layout, never infer keyboard occupation. */
class BrowserKeyboard implements PlatformKeyboard {
  readonly observations = new Observable<KeyboardObservation>(() => {});
  readonly inset = signal(0).asReadonly();
  start(): void {}
  stop(): void {}
  setVisible(_visible: boolean, _requestId: number): void {
    unsupported('keyboard.setVisible');
  }
}

/** Android: Kotlin publishes the visible viewport height it measures from WindowInsets, because the
 *  edge-to-edge WebView's `visualViewport` ignores the keyboard. The page hook is native→page and is never
 *  removed; Kotlin calls it for the WebView's whole lifetime and sends only changes. */
class AndroidKeyboard extends ViewportKeyboard {
  // This edge-to-edge host owns avoidance; page resize is not evidence of IME-driven shrink.
  // Native coverage is measured against the WebView, never min(page height, host height).

  constructor(private readonly shell: PlatformShell) {
    super();
    if (typeof window === 'undefined') return;
    window.__SOMS_VIEWPORT__ = (observation) => {
      if (isNativeKeyboardObservation(observation)) {
        this.publish(observation);
      }
    };
  }

  protected override observe(): void {
    this.seed();
  }

  // Keep the native hook installed across service teardown: native callbacks outlive Angular owners.

  override setVisible(visible: boolean, requestId: number): void {
    this.shell.setImeVisible(visible, requestId);
  }

  /** A reloaded page restores the current pair itself: the hook only delivers changes. */
  private seed(): void {
    const snapshot = this.shell.getViewportSnapshot();
    try {
      const observation: unknown = JSON.parse(snapshot);
      if (isNativeKeyboardObservation(observation)) {
        this.publish(observation);
      }
    } catch {
      // A malformed optional snapshot must not block Angular bootstrap.
    }
  }
}
function unsupported(capability: string): never {
  throw new UnsupportedCapabilityError(capability);
}

const webClipboard: PlatformBridge['clipboard'] = {
  async writeText(text) {
    const clipboard = globalThis.navigator?.clipboard;
    if (typeof clipboard?.writeText !== 'function')
      return unsupported('clipboard.writeText');
    await clipboard.writeText(text);
  },
};

function reject<T extends object>(prefix: string): T {
  return new Proxy({} as T, {
    get: (_target, prop) => {
      if (prop === 'then') return undefined;
      return () => unsupported(`${prefix}.${String(prop)}`);
    },
  });
}

function android<T extends object>(name: string, read: () => T | undefined): T {
  return new Proxy({} as T, {
    get: (_target, prop) => {
      if (typeof prop !== 'string') return undefined;
      return (...args: unknown[]) => {
        const bridge = requireNativeBridge(read(), name);
        const method: unknown = Reflect.get(bridge, prop);
        if (typeof method !== 'function')
          throw new MissingNativeBridgeError(`${name}.${prop}`);
        return method.apply(bridge, args);
      };
    },
  });
}

function createLaunch(native: boolean): PlatformLaunch {
  return {
    async report(update) {
      // Remove the HTML cover before native requests a visual-state snapshot.
      if (update.kind === 'ready') document.querySelector('.app-splash')?.remove();
      if (native) await tauriInvoke('launch_update', { update });
    },
  };
}
const nativeLaunch = createLaunch(true);
const browserLaunch = createLaunch(false);

const nativeOrigin = new NativeOrigin();
const browserOrigin = new BrowserOrigin();

class AndroidPlatformBridge implements PlatformBridge {
  readonly clipboard = webClipboard;
  readonly recording: NativeRecording = {
    listen: (handler) => listenEvent<NativeVoiceReady>('native-voice-ready', ({ payload }) => handler(payload)),
  };
  readonly nativeSession = nativeSession;
  readonly httpStream = nativeHttpStream;
  readonly nativeRecentTargets = nativeRecentTargets;
  readonly notificationHost = nativeNotificationHost;
  readonly desktopNotifications = unsupportedDesktopNotifications;
  readonly diagnostics = createNativeDiagnostics(['rust', 'kotlin']);
  readonly launch = nativeLaunch;
  readonly origin = nativeOrigin;
  readonly application = nativeApplication;
  readonly mediaUrl = createMediaUrl('http://media.localhost');
  readonly mediaCache = createNativeMediaCache(() => {
    const shell = requireNativeBridge(window.SomsShell, 'SomsShell');
    if (typeof shell.clearWebViewCache !== 'function')
      throw new MissingNativeBridgeError('SomsShell.clearWebViewCache');
    return shell.clearWebViewCache.bind(shell);
  });
  readonly kind = 'android' as const;
  sessionClient(): 'app' {
    return 'app';
  }
  async exitApplication(): Promise<void> {
    await tauriInvoke('exit_app');
  }
  async openExternalUrl(url: string): Promise<void> {
    await tauriInvoke('open_external_url', { url });
  }
  async createLocalVideoStream(path: string): Promise<LocalVideoStream | null> {
    if (!videoCasDigest(path)) return null;
    return tauriInvoke<LocalVideoStream>('create_native_video_stream', {
      path,
    });
  }
  readonly historyInterval = nativeHistoryInterval;
  private readonly shellBridge = android<PlatformShell>(
    'SomsShell',
    () => window.SomsShell,
  );
  readonly keyboard = new AndroidKeyboard(this.shellBridge);
  private readonly pendingSaves = new Map<
    string,
    {
      resolve: (destination: string | null) => void;
      reject: (error: Error) => void;
    }
  >();

  constructor() {
    if (typeof window === 'undefined') return;
    window.__SOMS_MEDIA_SAVE_RESULT__ = ({
      requestId,
      success,
      cancelled,
      destination,
    }) => {
      const pending = this.pendingSaves.get(requestId);
      if (!pending) return;
      this.pendingSaves.delete(requestId);
      if (success) pending.resolve(destination ?? null);
      else if (cancelled) pending.reject(new Error('media save cancelled'));
      else
        pending.reject(
          new Error('Android document save was cancelled or failed'),
        );
    };
  }

  rootBack(): void {
    this.shellBridge.backgroundTask();
  }
  async saveMedia(
    request: PlatformMediaSave,
    taskId: string,
  ): Promise<string | null> {
    const requestId = crypto.randomUUID();
    const saveResult = new Promise<string | null>((resolve, reject) => {
      this.pendingSaves.set(requestId, { resolve, reject });
    });
    try {
      const saved = this.media.save(
        requestId,
        request.path,
        request.filename,
        request.mimeType ?? '',
        taskId,
      );
      if (!saved) throw new Error('Android media save bridge is unavailable');
      if (saved === 'pending') return await saveResult;
      return null;
    } finally {
      this.pendingSaves.delete(requestId);
    }
  }
  async persistKeepToken(token: string, sessionUuid: string): Promise<void> {
    this.fcm.setSessionToken(token, sessionUuid);
  }
  async readStoredLogin(): Promise<StoredLogin | null> {
    const token = this.fcm.getSessionToken();
    const sessionUuid = this.fcm.getLoginSessionId();
    return token && sessionUuid ? { token, sessionUuid } : null;
  }
  async clearStoredToken(sessionUuid: string): Promise<void> {
    this.fcm.setSessionToken(null, sessionUuid);
  }
  async clearSessionNotifications(): Promise<void> {
    this.fcm.clearMessageNotifications();
  }
  readonly shell = this.shellBridge;
  readonly fcm = android<PlatformFcm>('SomsFcm', () => window.SomsFcm);
  readonly share = android<PlatformShare>('SomsShare', () => window.SomsShare);
  readonly media = android<PlatformMedia>('SomsMedia', () => window.SomsMedia);
  readonly upload = android<PlatformUpload>(
    'SomsUpload',
    () => window.SomsUpload,
  );
  readonly call = android<PlatformCall>('SomsCall', () => window.SomsCall);
  readonly video = android<PlatformVideo>('SomsVideo', () => window.SomsVideo);
}

class DesktopPlatformBridge implements PlatformBridge {
  readonly clipboard = webClipboard;
  readonly recording = reject<NativeRecording>('recording');
  readonly nativeSession = nativeSession;
  readonly httpStream = nativeHttpStream;
  readonly nativeRecentTargets = nativeRecentTargets;
  readonly notificationHost = nativeNotificationHost;
  readonly desktopNotifications = desktopNotifications;
  readonly diagnostics = createNativeDiagnostics(['rust']);
  readonly launch = nativeLaunch;
  readonly origin = nativeOrigin;
  readonly application = nativeApplication;
  constructor(readonly mediaUrl: PlatformMediaUrl) {}
  readonly mediaCache = createNativeMediaCache();
  readonly kind = 'desktop' as const;
  sessionClient(): 'desktop' {
    return 'desktop';
  }
  async exitApplication(): Promise<void> {
    await tauriInvoke('exit_app');
  }
  async openExternalUrl(url: string): Promise<void> {
    await tauriInvoke('open_external_url', { url });
  }
  async createLocalVideoStream(
    _path: string,
  ): Promise<LocalVideoStream | null> {
    unsupported('createLocalVideoStream');
  }
  readonly historyInterval = nativeHistoryInterval;
  rootBack(): void {}
  readonly keyboard = new BrowserKeyboard();
  readonly shell = reject<PlatformShell>('shell');
  readonly fcm = reject<PlatformFcm>('fcm');
  readonly share = reject<PlatformShare>('share');
  readonly media = reject<PlatformMedia>('media');
  readonly upload = reject<PlatformUpload>('upload');
  readonly call = reject<PlatformCall>('call');
  readonly video = reject<PlatformVideo>('video');
  async saveMedia(
    request: PlatformMediaSave,
    taskId: string,
  ): Promise<string | null> {
    return tauriInvoke<string>('save_media_desktop', {
      path: request.path,
      filename: request.filename,
      taskId: taskId || null,
    });
  }
  async persistKeepToken(token: string, sessionUuid: string): Promise<void> {
    await tauriInvoke('secure_set_token', { token, sessionUuid });
  }
  async readStoredLogin(): Promise<StoredLogin | null> {
    return tauriInvoke<StoredLogin | null>('secure_get_login');
  }
  async clearStoredToken(): Promise<void> {
    await tauriInvoke('secure_clear_token');
  }
  async clearSessionNotifications(): Promise<void> {
    await tauriInvoke('desktop_notifications_clear', { resetNavigation: true });
  }
}

class UnavailablePlatformBridge implements PlatformBridge {
  readonly clipboard = webClipboard;
  readonly recording = reject<NativeRecording>('recording');
  readonly nativeSession = reject<NativeSession>('nativeSession');
  readonly httpStream = consumeHttpStream;
  readonly nativeRecentTargets = reject<NativeRecentTargets>('nativeRecentTargets');
  readonly notificationHost = reject<NotificationHost>('notificationHost');
  readonly desktopNotifications = unsupportedDesktopNotifications;
  readonly diagnostics = browserDiagnostics;
  readonly launch = browserLaunch;
  readonly origin = browserOrigin;
  readonly application = browserApplication;
  readonly mediaUrl = createMediaUrl('');
  readonly mediaCache = browserMediaCache;
  readonly kind = 'browser' as const;
  sessionClient(): 'web' {
    return 'web';
  }
  async exitApplication(): Promise<void> {
    unsupported('exitApplication');
  }
  async openExternalUrl(url: string): Promise<void> {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
  async createLocalVideoStream(
    _path: string,
  ): Promise<LocalVideoStream | null> {
    unsupported('createLocalVideoStream');
  }
  readonly historyInterval = browserHistoryInterval;
  rootBack(): void {}
  readonly keyboard = new BrowserKeyboard();
  async saveMedia(request: PlatformMediaSave): Promise<string | null> {
    const anchor = document.createElement('a');
    anchor.href = this.mediaUrl.assetUrl(request.path);
    anchor.download = request.filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return null;
  }
  async persistKeepToken(): Promise<void> {
    unsupported('session.persistKeepToken');
  }
  async readStoredLogin(): Promise<StoredLogin | null> {
    unsupported('session.readStoredLogin');
  }
  async clearStoredToken(): Promise<void> {
    unsupported('session.clearStoredToken');
  }
  async clearSessionNotifications(): Promise<void> {
    const { clearBrowserMessageNotifications } = await import(
      '../browser-notification.adapter'
    );
    const clear = () => clearBrowserMessageNotifications();
    if (navigator.locks)
      await navigator.locks.request('soms-notification-projection', clear);
    else await clear();
  }
  readonly shell = reject<PlatformShell>('shell');
  readonly fcm = reject<PlatformFcm>('fcm');
  readonly share = reject<PlatformShare>('share');
  readonly media = reject<PlatformMedia>('media');
  readonly upload = reject<PlatformUpload>('upload');
  readonly call = reject<PlatformCall>('call');
  readonly video = reject<PlatformVideo>('video');
}

const androidPlatform = new AndroidPlatformBridge();
const unavailablePlatform = new UnavailablePlatformBridge();

const desktopPlatform = new DesktopPlatformBridge(
  createMediaUrl('media://localhost'),
);
const windowsPlatform = new DesktopPlatformBridge(
  createMediaUrl('http://media.localhost'),
);

function selectPlatform(): PlatformBridge {
  if (isAndroidNative()) return androidPlatform;
  if (isTauri()) {
    return typeof navigator !== 'undefined' &&
      /Windows/i.test(navigator.userAgent)
      ? windowsPlatform
      : desktopPlatform;
  }
  return unavailablePlatform;
}

/** Forwards every read to the platform selected at that moment. A captured token stays valid
 * when a test or a late shell install changes the host after injection. */
const livePlatform: PlatformBridge = new Proxy({} as PlatformBridge, {
  get(_target, prop) {
    if (prop === 'then') return undefined;
    const platform = selectPlatform();
    const value = Reflect.get(platform, prop, platform);
    return typeof value === 'function' ? value.bind(platform) : value;
  },
});

/** Bootstrap and Angular share the same live facade; captured methods keep their selected host. */
export function bootstrapPlatform(): PlatformBridge {
  return livePlatform;
}
