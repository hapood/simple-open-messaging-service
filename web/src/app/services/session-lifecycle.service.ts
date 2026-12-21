import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import { AppDataLifetime } from './app-data-lifetime.service';
import {
  SessionSupersededError,
  type LoginSessionId,
} from './session/session-identity';

/** Protocol identity captured alongside app-owned work cancellation.
 * One signal per session transition: replaced when a transition begins,
 * surviving admission. Holders fence by signal identity, never by reading
 * the current scope. */
export interface SessionWorkScope {
  readonly sessionId: LoginSessionId | null;
  readonly signal: AbortSignal;
}

/**
 * The sole session binding owner. Each session transition aborts the
 * previous binding's signal and installs a fresh scope; successful
 * authentication publishes the identity without replacing the signal, so
 * work admitted during the transition (database restoration, outbox) stays
 * current. Browser ownership and Rust remain the durable admission
 * authorities; this class owns renderer-side work cancellation only.
 */
@Injectable({ providedIn: 'root' })
export class SessionLifecycleService {
  private sessionId: LoginSessionId | null = null;
  private controller = new AbortController();
  private scope?: SessionWorkScope;
  private readonly invalidated = new Subject<void>();
  readonly invalidated$ = this.invalidated.asObservable();
  private readonly ended = new Subject<void>();
  readonly ended$ = this.ended.asObservable();

  constructor(
    private readonly appData: AppDataLifetime,
  ) {
    // Renderer termination ends whatever session work is current; a fresh
    // binding can never be installed afterwards.
    this.appData.signal.addEventListener(
      'abort',
      () => this.controller.abort(),
      { once: true },
    );
    if (this.appData.signal.aborted) this.controller.abort();
  }

  capture(): SessionWorkScope {
    if (
      this.scope?.sessionId !== this.sessionId ||
      this.scope.signal !== this.controller.signal
    ) {
      this.scope = Object.freeze({
        sessionId: this.sessionId,
        signal: this.controller.signal,
      });
    }
    return this.scope;
  }

  isCurrent(scope: SessionWorkScope): boolean {
    return scope.signal === this.controller.signal && !scope.signal.aborted;
  }

  /** Resource/IPC callers still carry the captured UUID to their admission authority. */
  assertCurrent(scope: SessionWorkScope): void {
    if (!this.isCurrent(scope)) throw new SessionSupersededError();
  }

  /** A new authentication requires the previous session to be invalidated first. */
  assertCanAuthenticate(): void {
    this.appData.assertActive();
    if (this.sessionId !== null) throw new SessionSupersededError();
  }

  /** Session FSM callback: the transition succeeded; publish the admitted identity.
   * The transition's signal survives, so restoration work stays current. */
  publishIdentity(sessionId: LoginSessionId): void {
    this.appData.assertActive();
    if (this.controller.signal.aborted) throw new SessionSupersededError();
    if (this.sessionId !== null && this.sessionId !== sessionId)
      throw new SessionSupersededError();
    this.sessionId = sessionId;
  }

  /** Compatibility spelling for existing protocol consumers. */
  bindSession(sessionId: LoginSessionId): void {
    this.publishIdentity(sessionId);
  }

  /** Session FSM callback: a transition begins; retire the previous
   * session's work and drop the admitted identity. */
  invalidateSession(): void {
    const previous = this.controller;
    this.controller = new AbortController();
    if (this.appData.signal.aborted) this.controller.abort();
    this.sessionId = null;
    previous.abort();
    this.invalidated.next();
  }

  /** Abort the current session's asynchronous preparation without beginning
   * a new transition; the next transition installs a fresh scope. */
  abortSessionWork(): void {
    this.controller.abort();
  }

  /** In-memory reset notification; physical cleanup belongs to the host authority. */
  endSession(): void {
    this.ended.next();
  }
}
