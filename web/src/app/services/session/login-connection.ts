import {
  SessionSupersededError,
  type LoginSessionId,
} from './session-identity';

export interface LoginWorkScope {
  readonly sessionId: LoginSessionId | null;
  readonly signal: AbortSignal;
}

/** One immutable runtime admission boundary. Persistence and login transitions belong to the owner. */
export class LoginConnection {
  private readonly cancellation = new AbortController();
  private readonly scope: LoginWorkScope;

  constructor(readonly id: LoginSessionId | null) {
    this.scope = Object.freeze({
      sessionId: id,
      signal: this.cancellation.signal,
    });
  }

  capture(): LoginWorkScope {
    return this.scope;
  }

  isCurrent(scope: LoginWorkScope): boolean {
    return scope === this.scope && !this.cancellation.signal.aborted;
  }

  assertCurrent(scope: LoginWorkScope): void {
    if (!this.isCurrent(scope)) throw new SessionSupersededError();
  }

  end(): void {
    this.cancellation.abort();
  }
}
