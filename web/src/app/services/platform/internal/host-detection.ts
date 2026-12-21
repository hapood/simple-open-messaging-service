import './native-globals';

/** True when running inside the Tauri desktop webview. Detected via the IPC global Tauri injects
 *  before page scripts run — no SDK import needed. */
export function isTauri(): boolean {
  return (
    typeof window !== 'undefined' && window.__TAURI_INTERNALS__ !== undefined
  );
}

/** Android host fact used only by the platform factory. Native lifecycle policy belongs to Rust. */
export function isAndroid(): boolean {
  return (
    typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)
  );
}

/** True when running in the Android Tauri shell. Only the platform factory should read this. Business code uses the injected platform; a missing Android bridge throws there
 *  instead of being optional-chained away. */
export function isAndroidNative(): boolean {
  return isTauri() && isAndroid();
}
