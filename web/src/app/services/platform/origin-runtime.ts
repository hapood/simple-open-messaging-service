import { signal } from '@angular/core';
import { canonicalOrigin } from '../origin/server-origin';
import { tauriInvoke } from './internal/native-ipc';
import type {
  ClientCompatStatus,
  OriginMode,
  PlatformOrigin,
  ServerSetupProbe,
  ServerSetupResult,
} from './origin';
import { UnsupportedCapabilityError } from './unsupported-capability-error';

/** Native presentation mirror. Rust owns configuration, selection and failover;
 * renderer reads never choose or rewrite an active endpoint. */
export class NativeOrigin implements PlatformOrigin {
  private readonly primary = signal('');
  private readonly secondary = signal<string | null>(null);
  readonly apiOrigin = this.primary.asReadonly();
  readonly apiOriginSecondary = this.secondary.asReadonly();

  constructor() {
    // Android installs this synchronous persisted mirror before page scripts.
    // Desktop restores the primary from Rust in the config guard after boot's
    // origin pick; do not move that query ahead of native session restoration.
    const store =
      typeof window === 'undefined' ? undefined : window.SomsSecureStore;
    this.primary.set(canonicalOrigin(store?.getApiOrigin() ?? ''));
    const secondary = store?.getApiOriginSecondary();
    this.secondary.set(secondary ? canonicalOrigin(secondary) : null);
  }

  apiOriginIsEmpty(): boolean {
    return this.apiOrigin() === '';
  }

  isConfigured(): Promise<boolean> {
    return tauriInvoke<boolean>('is_origin_configured');
  }

  async restoreConfiguredOrigin(): Promise<void> {
    const origin = await tauriInvoke<string>('get_api_origin');
    if (origin) this.syncApiOriginSignal(origin);
  }

  async getOriginMode(): Promise<OriginMode> {
    const mode = await tauriInvoke<string>('get_origin_mode');
    return mode === 'secondary' ? 'secondary' : 'primary';
  }

  async getActiveApiOrigin(): Promise<string> {
    return canonicalOrigin(await tauriInvoke<string>('get_active_api_origin'));
  }

  // Preserve the existing login/QR reuse gate. Rust's select_lock serializes
  // races but does not cache their result: removing this would probe on every
  // QR poll. This cache never selects endpoints or schedules retries/failover.
  private loginPickPromise: Promise<string> | null = null;

  pickLoginOrigin(force = false): Promise<string> {
    if (force) this.loginPickPromise = null;
    if (!this.loginPickPromise) {
      const pending = tauriInvoke<string>('init_pick_origin').catch(
        (error: unknown) => {
          // An older failed pick must not clear a forced pick or a post-commit one.
          if (this.loginPickPromise === pending) this.loginPickPromise = null;
          throw error;
        },
      );
      this.loginPickPromise = pending;
    }
    return this.loginPickPromise;
  }

  cancelPickLoginOrigin(): void {
    this.loginPickPromise = null;
    void tauriInvoke<void>('cancel_pick_origin').catch(() => undefined);
  }

  syncServerOrigins(
    primary: string,
    secondary: string | null,
    active: string,
  ): void {
    this.loginPickPromise = null;
    this.primary.set(primary);
    this.secondary.set(secondary);
    // Record the committed pair together, without sending an intermediate
    // configuration back to Rust. Rust remains authoritative at restart.
    window.SomsSecureStore?.recordServerOrigins(
      primary,
      secondary,
      secondary === active ? 'secondary' : 'primary',
    );
  }

  syncApiOriginSignal(origin: string): void {
    this.primary.set(canonicalOrigin(origin));
  }

  checkClientCompat(origin: string): Promise<ClientCompatStatus> {
    return tauriInvoke<ClientCompatStatus>('init_compat_status', { origin });
  }

  beginServerSetup(): Promise<string> {
    return tauriInvoke<string>('begin_server_setup');
  }

  checkServerSetup(id: string, origin: string): Promise<ServerSetupProbe> {
    return tauriInvoke<ServerSetupProbe>('check_server_setup', { id, origin });
  }

  commitServerSetup(
    id: string,
    useAdvertised: boolean,
  ): Promise<ServerSetupResult> {
    return tauriInvoke<ServerSetupResult>('commit_server_setup', {
      id,
      useAdvertised,
    });
  }

  cancelServerSetup(id: string): Promise<void> {
    return tauriInvoke<void>('cancel_server_setup', { id });
  }
}

/** A browser always uses same-origin relative URLs. Native setup/mirror writes
 * cannot mutate this state, even if native globals appear after assembly. */
export class BrowserOrigin implements PlatformOrigin {
  readonly apiOrigin = signal('').asReadonly();
  readonly apiOriginSecondary = signal<string | null>(null).asReadonly();
  apiOriginIsEmpty(): boolean {
    return true;
  }
  async isConfigured(): Promise<boolean> {
    return true;
  }
  async restoreConfiguredOrigin(): Promise<void> {}
  async getOriginMode(): Promise<OriginMode> {
    return 'primary';
  }
  async getActiveApiOrigin(): Promise<string> {
    return '';
  }
  async pickLoginOrigin(): Promise<string> {
    return '';
  }
  cancelPickLoginOrigin(): void {}
  syncServerOrigins(): void {
    throw new UnsupportedCapabilityError('origin.syncServerOrigins');
  }
  syncApiOriginSignal(): void {
    throw new UnsupportedCapabilityError('origin.syncApiOriginSignal');
  }
  async checkClientCompat(): Promise<ClientCompatStatus> {
    throw new UnsupportedCapabilityError('origin.checkClientCompat');
  }
  async beginServerSetup(): Promise<string> {
    throw new UnsupportedCapabilityError('origin.beginServerSetup');
  }
  async checkServerSetup(): Promise<ServerSetupProbe> {
    throw new UnsupportedCapabilityError('origin.checkServerSetup');
  }
  async commitServerSetup(): Promise<ServerSetupResult> {
    throw new UnsupportedCapabilityError('origin.commitServerSetup');
  }
  async cancelServerSetup(): Promise<void> {
    throw new UnsupportedCapabilityError('origin.cancelServerSetup');
  }
}
