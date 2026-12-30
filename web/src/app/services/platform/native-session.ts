import type { SessionAccount } from '../session/session-store';
import type { LogoutOutcome } from '../session/logout-outcome';

export interface NativeSessionSnapshot {
  sessionUuid: string;
  account: SessionAccount;
}

/** Commands to the Rust login owner. Renderer admission stays in AuthService. */
export interface NativeSession {
  resetFrontend(sessionUuid: string | null): Promise<void>;
  beginLogin(): Promise<string>;
  activate(
    token: string,
    sessionUuid: string,
    account: SessionAccount,
  ): Promise<NativeSessionSnapshot>;
  restore(
    token: string,
    sessionUuid: string,
  ): Promise<NativeSessionSnapshot | null>;
  validateCache(): Promise<void>;
  recreateCache(sessionUuid: string): Promise<void>;
  clearToken(sessionUuid: string): Promise<void>;
  beginLogout(): Promise<void>;
  logoutStatus(): Promise<string>;
  tryLogout(): Promise<LogoutOutcome>;
  cancelLogoutAttempt(): Promise<void>;
  finishLogout(localOnly: boolean): Promise<void>;
}
