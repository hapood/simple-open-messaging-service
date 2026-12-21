/** Low-level native host declarations, detection and IPC. Business origin and media
 * behavior is supplied by the injected platform capabilities, not this module. */
import type { StandardMessage } from '../../realtime-transport';
import type { CallSnapshotUpdate } from '../../call-adapter';

/** The ports used from Tauri's global API. withGlobalTauri installs every member
 * before page scripts run; only the host object itself is absent in a browser. */
export interface NativeTauri {
  core: {
    Channel: new <T>(onmessage?: (message: T) => void) => {
      onmessage: (message: T) => void;
    };
    invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
  event: {
    emit: (event: string, payload?: unknown) => Promise<void>;
    listen: (
      event: string,
      handler: (e: { payload: unknown }) => void,
    ) => Promise<() => void>;
  };
}

/** Android's persisted presentation mirror. Rust owns native configuration and
 * origin selection; the origin capability seeds display state from this bridge
 * and records committed configurations without sending them back into Rust. */
interface SomsSecureStore {
  getApiOrigin(): string | null;
  recordServerOrigins(
    primary: string,
    secondary: string | null,
    mode: 'primary' | 'secondary',
  ): void;
  /** Persisted secondary (LAN) origin for presentation; Rust owns fallback selection. */
  getApiOriginSecondary(): string | null;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    /** Android origin presentation mirror; absent on desktop and browser. */
    SomsSecureStore?: SomsSecureStore;
    /** Installed by Tauri v2 with app.withGlobalTauri enabled. Native adapters
     * validate the port they use; browser hosts do not install a substitute. */
    __TAURI__?: NativeTauri;
    /** Android registration completion callback. Page callbacks remain optional
     * until their owning service installs them. Rust owns notification opening;
     * the Android adapter only delivers OS notification clicks. */
    __SOMS_FCM_REGISTRATION__?: (result: {
      requestId: string;
      token?: string;
      error?: string;
    }) => void;
    SomsFcm?: {
      preparePushRegistration: (requestId: string, replace: boolean) => void;
      getToken: () => string | null;
      clearMessageNotifications: () => void;
      requestToken: () => void;
      requestNotificationPermission: () => void;
      /** System notification status as a JSON string `{"enabled":boolean,"canRequest":boolean}`.
       *  `enabled` = the master app-level toggle (areNotificationsEnabled); `canRequest` = requesting now
       *  would surface the prompt (Android 13+, not yet enabled, not permanently denied). Android-only. */
      getNotificationStatus: () => string;
      /** Open the system per-app notification settings — the manual path when `canRequest` is false
       *  (permanently denied on 13+, or pre-13 where there's no runtime prompt at all). Android-only. */
      openNotificationSettings: () => void;
      /** Whether the POST_NOTIFICATIONS prompt has ever been shown (persisted by native's
       *  onRequestPermissionsResult). Seeds PushService's one-shot auto-prompt guard so it fires once
       *  EVER, not once per cold start. Android-only. */
      getNotifPermRequested: () => boolean;
      /** Away-notification preview privacy mode used by the native fetcher. */
      getNotificationPreviewMode: () => string;
      /** Persist notification preview privacy in native client state and clear old previews. */
      setNotificationPreviewMode: (mode: string) => void;
      getNotificationAlertPolicy: () => string;
      setNotificationAlertPolicy: (policy: string) => void;
      /** Persist credentials through Android secure storage for the Rust-owned session.
       * Pass null on logout; the session UUID identifies the admitted login. */
      setSessionToken: (token: string | null, sessionUuid: string) => void;
      /** Read the encrypted credential for native session restoration without a
       * plaintext JS-storage copy. Null means no stored login. Android-only. */
      getSessionToken: () => string | null;
      /** Synchronous read of the login UUID saved beside the session token. Rust admits a restored
       *  login only while this UUID still matches its lifecycle record. Android-only. */
      getLoginSessionId: () => string | null;
      /** Read the Rust runtime's connection state through the Android adapter
       * ('connecting'|'open'|'reconnecting'|'closed') before its next transition. */
      getConnState: () => string;
      /** Delegate configured-origin reachability to the shared Rust selector. */
      pickActiveOrigin: () => string | null;
      /** User tapped the disconnected chip: request immediate retry in Rust (the JS→native
       *  retry channel — parity with the worker's retry-now and Rust's sse_net(online:true)). Delivered as
       *  an ACTION_RETRY Intent; a no-op if the stream is already open. Android-only. */
      retryNow: () => void;
      /** Ask Rust to replace even an open /events stream after a missing HELLO.
       * Unlike retryNow, this also replaces an already-open connection. Android-only. */
      forceReconnect: () => void;
      /** Replay the cached+merged HELLO to a freshly-attached webview (renderer reclaim / FGS-pre-connected
       *  cold start). A retained open stream does NOT re-push HELLO on its own (it is sent once per
       *  register); Rust caches HELLO + merges every revision frame, and this hands the current
       *  merged value to the just-installed __SOMS_EVENT__ hook — no reconnect. No-op when the cache is
       *  empty. Android-only. */
      replayHello: () => void;
      /** Read the persisted 6-hour background-sync preference. Defaults to true.
       * Android-only; the selected platform rejects this operation on other hosts. */
      getPollingEnabled: () => boolean;
      /** Enable/disable the 6-hour background-sync poller: persists the pref into EncryptedSharedPreferences
       *  AND cancels / re-enqueues the WorkManager schedule. Android-only. */
      setPollingEnabled: (enabled: boolean) => void;
      /** Whether the dataSync foreground service (RealtimeService) is enabled (default false). Android-only. */
      getForegroundServiceEnabled: () => boolean;
      /** Enable/disable the foreground service: persists the pref AND starts/stops the service to match. Android-only. */
      setForegroundServiceEnabled: (enabled: boolean) => void;
      /** Next scheduled WorkManager poll time (epoch ms), or -1 if not scheduled. For the Settings display. Android-only. */
      getNextPullTime: () => number;
      /** FCM status snapshot as a JSON string `{"hasToken":boolean,"lastCheck":number}`. `hasToken` is the
       *  proxy for "FCM available" (a token was obtained → Google Play Services present). Android-only. */
      getFcmStatus: () => string;
      /** Manual FCM availability check — force a token fetch + refresh lastCheck, bypassing the daily gate. Android-only. */
      requestFcmCheck: () => void;
      /** Hand the server's Firebase client config (the 4 fields, folded into GET /client/compat) to
       *  native so it persists it in EncryptedSharedPreferences and (re)initializes FirebaseApp. Pass a
       *  JSON string `{apiKey,projectId,appId,gcmSenderId}` to configure/reconfigure (a different project →
       *  deleteToken + deleteApp + re-init + new token, routed through __SOMS_FCM_TOKEN__), or null to clear
       *  (server has no FCM config → native tears down Firebase). Android-only. */
      setFirebaseConfig: (config: string | null) => void;
      /** Synchronous read of the currently-persisted Firebase client config JSON string (or null). Used to
       *  detect whether a freshly-fetched server config differs before reconfiguring native. Android-only. */
      getFirebaseConfig: () => string | null;
    };
    __SOMS_FCM_TOKEN__?: (token: string) => void;
    __SOMS_NOTIFICATION_OPEN__?: (raw: string) => void;
    /** Android share-sheet notification. Pull from SomsShare so the payload remains recoverable until ack. */
    __SOMS_SHARE_AVAILABLE__?: () => void;
    SomsShare?: {
      getPending: () => string | null;
      acknowledge: (id: string) => boolean;
    };
    /** Android system Back ingress. The page assigns this once and does not remove it.
     * Android does not decide root behavior from WebView.canGoBack. */
    __SOMS_BACK__?: () => void;
    /** Android Predictive Back lifecycle. Optional until the web navigation layer implements gesture-driven
     *  previews; native commit falls back to {@link __SOMS_BACK__} while this hook is absent. Coordinates are
     *  physical WebView pixels, progress is 0..1, and swipeEdge follows Android's LEFT/RIGHT constants. */
    __SOMS_PREDICTIVE_BACK__?: (
      event:
        | {
            kind: 'start' | 'progress';
            progress: number;
            touchX: number;
            touchY: number;
            swipeEdge: number;
          }
        | { kind: 'cancel' | 'commit' },
    ) => void;
    /** Kotlin `@JavascriptInterface` (MainActivity.SomsShellInterface): returns the per-device status-bar
     *  / gesture-bar insets as JSON `{"top":int,"bottom":int}` (CSS px). Android WebView is edge-to-edge
     *  but env(safe-area-inset-*) returns 0, so this is the only source of --soms-safe-top. Read once in
     *  main.ts before bootstrap for a FOUC-free first paint. Keyboard exposure is atomic: a snapshot seeds
     *  the visible viewport height at boot, one command requests visibility, and later heights arrive
     *  through {@link __SOMS_VIEWPORT__}. */
    SomsShell?: {
      getSafeInsets: () => string;
      /** Match transparent Android system-bar icon contrast to the resolved web theme. */
      setSystemBarTheme: (dark: boolean) => void;
      /** Raise/lower the Android Kotlin diagnostic sink with the shared runtime debug gate. */
      setDebugLogging: (enabled: boolean) => void;
      /** Structured NativeKeyboardObservation JSON, or null before the first host measurement. */
      getViewportSnapshot: () => string;
      setImeVisible: (visible: boolean, requestId: number) => void;
      showComposer: (contextJson: string) => void;
      setComposerBounds: (boundsJson: string) => void;
      updateComposer: (patchJson: string) => void;
      acknowledgeComposerAction: (actionId: number, accepted: boolean) => void;
      hideComposer: (contextId: number) => void;
      /** Clear Android WebView's HTTP memory/disk cache without touching cookies or web storage. */
      clearWebViewCache: () => void;
      /** Android root Back: move the task to the background. Desktop root Back does not call this. */
      backgroundTask: () => void;
    };
    __SOMS_COMPOSER_EVENT__?: (
      event: import('../../native-composer.service').NativeComposerEvent,
    ) => void;
    /** Kotlin `@JavascriptInterface` (MainActivity.SomsCallInterface): commands enter the Rust-owned
     *  call lifecycle through this bridge. Kotlin adapts platform media and OS capabilities; Angular
     *  renders the call controls. Events arrive through {@link __SOMS_EVENT__} for server frames and
     *  {@link __SOMS_CALL_EVENT__} for Rust-owned snapshots.
     *  Android-only. Business code calls the injected platform bridge, which throws if this object is missing. */
    SomsCall?: {
      initiate: (
        threadId: number,
        callSid: string,
        callType: 'AUDIO' | 'VIDEO',
        peerAccount: string,
        peerNamespaceId: number,
      ) => void;
      accept: (callSid: string) => void;
      decline: (callSid: string) => void;
      cancel: (callSid: string) => void;
      end: (callSid: string, reason?: string) => void;
      setSpeakerEnabled: (enabled: boolean) => void;
      signal: (callSid: string, kind: string, payload: string) => void;
      setMuted: (muted: boolean) => void;
      /** One-way AUDIO→VIDEO upgrade on the existing RTCPeerConnection. Permission and SDP renegotiation
       *  are native-owned; failure leaves the audio leg connected. */
      upgradeToVideo: () => void;
      /** Synchronous JSON snapshot of the live call (CallController.snapshotJson) — the web call UI
       *  re-derives its state from this on boot / WebView re-attach with no SSE wait. */
      getSnapshot: () => string;
      /** Toggle the capture between the front (self-view) + back cameras (like WhatsApp/FaceTime). A no-op
       *  on an AUDIO call. Native (Phase 4): swaps the VideoCapturer's CameraEnumerator lens + re-binds the
       *  local video track. */
      switchCamera: () => void;
      /** Camera on/off (mute video, keep audio). Disables the local video track + covers the self-view;
       *  the remote side sees a frozen/black frame. */
      setCameraEnabled: (enabled: boolean) => void;
      /** Report the on-screen rects of the remote + self video "holes" (JSON `{x,y,w,h}` in CSS px) so
       *  native positions its sibling SurfaceViewRenderer/TextureView overlays exactly over the transparent
       *  holes the Angular layout punches (the barcode-scanner overlay technique). Called on mount, resize,
       *  scroll, rotation; pass nulls to hide the surfaces. */
      setVideoRect: (remote: string | null, self: string | null) => void;
      /** Android in-app minimized window. Web hides its own float while this is shown. */
      setInAppFloat: (shown: boolean, video: boolean) => void;
      /** High-frequency self-view drag path in absolute CSS px. Native uses translationX/Y only; the final
       *  position is committed through setVideoRect when the gesture ends. */
      setSelfVideoPosition: (x: number, y: number) => void;
      /** Swap which video is full-bleed vs PiP (a tap on the self PiP): the local camera ↔ the peer's swap
       *  renderers (mirrors follow). No-op on an AUDIO call. */
      swapVideo: () => void;
    };
    SomsUpload?: {
      pickPhotos: (requestId: string) => void;
      pickFile: (requestId: string) => void;
    };
    /** Android destination bridge. Kotlin opens the album or document target; Rust streams into it. */
    SomsMedia?: {
      save: (
        requestId: string,
        mediaPath: string,
        filename: string,
        mimeType: string,
        taskId: string,
      ) => string;
    };
    /** Android Media3 chat-video bridge. Only canonical CAS paths are accepted natively. */
    SomsVideo?: {
      open: (streamUrl: string, digest: string) => void;
    };
    /** Emitted after the native player has persisted the first rendered frame as a local WebP. */
    __SOMS_MEDIA_SAVE_RESULT__?: (payload: {
      requestId: string;
      success: boolean;
      cancelled?: boolean;
      destination?: string;
    }) => void;
    __SOMS_UPLOAD_PICKED__?: (payload: {
      requestId: string;
      items: import('../../native-upload.service').NativeUploadSelection[];
    }) => void;
    __SOMS_UPLOAD_INSPECTING__?: (payload: { requestId: string }) => void;
    /** Native media adapter→JS push: the Rust call runtime's current snapshot
     *  ({phase, callSid, …, mediaState, startedAt, muted}) whenever a transition the native layer owns
     *  fires (media connect/disconnect/failed, mute, phase changes). The Android call adapter forwards it
     *  to the snapshot listener every host shares; absent on browser/desktop (no native call layer there).
     *  Fields the native runtime does not own are omitted and keep their current value. `peerName` is
     *  present only when the native side seeded it from the CALL_INCOMING FCM push (a cold-started callee
     *  has no live SSE, so it never got CALL_EVENT{incoming}). Empty for the foreground path (the SSE
     *  frame owns the name there). */
    __SOMS_CALL_EVENT__?: (snapshot: CallSnapshotUpdate) => void;
    /** Kotlin→JS push (MainActivity.onPictureInPictureModeChanged): fired with `true` when the activity
     *  enters PiP (a connected VIDEO call the user backgrounded) + `false` on exit. The call chrome hides
     *  itself in PiP (only the native remote video shows in the PiP window). Installed by CallScreenComponent. */
    __SOMS_PIP__?: (inPip: boolean) => void;
    __SOMS_CALL_FLOAT__?: (action: 'restore') => void;
    /** Kotlin→JS host-scoped geometry and explicit animation observations (CSS px). */
    __SOMS_VIEWPORT__?: (
      observation: import('../../keyboard-observation').NativeKeyboardObservation,
    ) => void;
    /** Android adapter→JS push: one `/events` frame forwarded from the Rust-owned
     *  SSE, so the Android WebView consumes realtime without opening its own worker. Installed by the
     *  NativeEventTransport; browser uses a worker and desktop uses Tauri events.
     *  Kotlin guards the call (`window.__SOMS_EVENT__ && …`), so frames arriving before the transport
     *  installs the hook are silently dropped and recovered by the app-open HWM catch-up. */
    __SOMS_EVENT__?: (envelope: StandardMessage) => void;
    /** Android adapter→JS push: a connection-state transition
     *  ('connecting'|'open'|'reconnecting'|'closed') of the native /events stream, so the ConnectionBanner
     *  reflects the Rust-owned connection through the Android adapter. Installed by the NativeEventTransport; the current value is
     *  also readable synchronously via `SomsFcm.getConnState()` (Kotlin only pushes on transitions). */
    __SOMS_CONN_STATE__?: (state: string) => void;
    /** Android adapter→JS push: the scheduled ms until the native stream's next
     *  reconnect attempt, so the ConnectionBanner can render a live countdown (the facade owns the clock;
     *  this just delivers the one-shot deadline computed by the shared Rust runtime). Installed
     *  by the NativeEventTransport; a no-op until then (Kotlin guards the call). */
    __SOMS_RECONNECT_IN__?: (ms: number) => void;
  }
}
