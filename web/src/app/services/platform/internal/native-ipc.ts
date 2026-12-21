import type { NativeTauri } from './native-globals';

/** A selected native capability is a contract, not an optional browser fallback. */
export class MissingNativeBridgeError extends Error {
  constructor(readonly bridge: string) {
    super(`${bridge} bridge is unavailable`);
    this.name = 'MissingNativeBridgeError';
  }
}

export function requireNativeBridge<T extends object>(
  bridge: T | undefined,
  name: string,
): T {
  if (
    bridge === null ||
    (typeof bridge !== 'object' && typeof bridge !== 'function')
  )
    throw new MissingNativeBridgeError(name);
  return bridge;
}

function requireMethod<T extends object, K extends keyof T>(
  bridge: T,
  key: K,
  name: string,
): T[K] {
  const method = bridge[key];
  if (typeof method !== 'function')
    throw new MissingNativeBridgeError(`${name}.${String(key)}`);
  return method;
}

function requireTauri(): NativeTauri {
  return requireNativeBridge(
    typeof window === 'undefined' ? undefined : window.__TAURI__,
    'Tauri',
  );
}

/** Validate only the port being used. A command does not depend on event or
 * channel installation, but neither may silently disappear when requested. */
export function requireNativeCore(): NativeTauri['core'] {
  return requireNativeBridge(requireTauri().core, 'Tauri.core');
}

export function requireNativeEvent(): NativeTauri['event'] {
  return requireNativeBridge(requireTauri().event, 'Tauri.event');
}

export function requireNativeChannel(): NativeTauri['core']['Channel'] {
  return requireMethod(requireNativeCore(), 'Channel', 'Tauri.core');
}

export function tauriInvoke<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  try {
    const core = requireNativeCore();
    const invoke = requireMethod(core, 'invoke', 'Tauri.core');
    const promise = invoke.call(core, cmd, args) as Promise<T>;
    void promise.catch((error) =>
      console.error(`[tauri] ${cmd} failed:`, error),
    );
    return promise;
  } catch (error) {
    return Promise.reject(error);
  }
}

/** Native-only subscription. Browser callers must use their selected capability,
 * never treat a missing event bridge as a successful registration. */
export async function listenEvent<T = unknown>(
  event: string,
  handler: (e: { payload: T }) => void,
): Promise<() => void> {
  const events = requireNativeEvent();
  const listen = requireMethod(events, 'listen', 'Tauri.event');
  const unlisten = await listen.call(events, event, (e) =>
    handler({ payload: e.payload as T }),
  );
  if (typeof unlisten !== 'function')
    throw new Error('Tauri.event.listen returned an invalid unlisten function');
  return unlisten;
}
