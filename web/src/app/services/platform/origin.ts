import type { Signal } from '@angular/core';
import type { FirebaseClientConfigPayload } from '../push/firebase-client-config';

export type OriginMode = 'primary' | 'secondary';

export interface ClientCompatStatus {
  serverVersion: string;
  incompatible: boolean;
}

export interface ServerSetupProbe {
  primaryOrigin?: string | null;
  lanOrigin?: string | null;
  firebaseConfig?: FirebaseClientConfigPayload | null;
}

export interface ServerSetupResult {
  origins: { primary: string; secondary: string | null };
  active: string;
}

/** Configured addresses are presentation state, never native routing authority.
 * Capture this capability for the lifetime of an operation; the platform may be
 * resolved live for subsequent operations, not partway through a setup or login. */
export interface PlatformOrigin {
  readonly apiOrigin: Signal<string>;
  readonly apiOriginSecondary: Signal<string | null>;
  apiOriginIsEmpty(): boolean;
  isConfigured(): Promise<boolean>;
  restoreConfiguredOrigin(): Promise<void>;
  getOriginMode(): Promise<OriginMode>;
  getActiveApiOrigin(): Promise<string>;
  pickLoginOrigin(force?: boolean): Promise<string>;
  cancelPickLoginOrigin(): void;
  /** Mirror Rust's committed configuration, without selecting an endpoint. */
  syncServerOrigins(
    primary: string,
    secondary: string | null,
    active: string,
  ): void;
  /** Restore only presentation state; do not write native configuration. */
  syncApiOriginSignal(origin: string): void;
  checkClientCompat(origin: string): Promise<ClientCompatStatus>;
  beginServerSetup(): Promise<string>;
  checkServerSetup(id: string, origin: string): Promise<ServerSetupProbe>;
  commitServerSetup(
    id: string,
    useAdvertised: boolean,
  ): Promise<ServerSetupResult>;
  cancelServerSetup(id: string): Promise<void>;
}
