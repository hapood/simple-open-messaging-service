import type { Signal } from '@angular/core';
import type { Observable } from 'rxjs';
import type { ThreadNavigationIntent } from '../thread-navigation-intent';
import type { WorkspaceNavigation } from './workspace-navigation.contract';

export type ApplicationPage =
  | { readonly kind: 'login' }
  | { readonly kind: 'register' }
  | { readonly kind: 'config' }
  | { readonly kind: 'set-password' }
  | { readonly kind: 'home' }
  | { readonly kind: 'forbidden'; readonly attemptedUrl: string }
  | { readonly kind: 'not-found'; readonly attemptedUrl: string };

/** Target API only: the legacy Router adapter has not implemented this contract.
 * One application admission owner selects pages and coordinates history. Each
 * mounted page owns its popup stack; page destruction, not this API, releases
 * dialogs and submits their remaining depth decrement exactly once. */
export interface ApplicationNavigation extends WorkspaceNavigation {
  /** Null until initial URL parsing and admission select a page. */
  readonly page: Signal<ApplicationPage | null>;
  readonly ready: Signal<boolean>;

  openLogin(): Observable<void>;
  /** Establish login as predecessor, including direct registration entry. */
  openRegister(): Observable<void>;
  /** Establish login as predecessor. Platform capability/admission still applies. */
  openConfig(): Observable<void>;

  /** Queue one Back request, never directly dismiss a UI layer. JS exclusively
   * executes programmatic history traversal; browser events dispatch business Back.
   * Unready or busy is not root, and absence of a reply never permits exit. */
  back(): void;
}

/** Restricted to startup/session orchestration, not arbitrary UI callers. */
export interface ApplicationNavigationLifecycle {
  /** Install navigation handling and the single application stub before user
   * interaction. Preserve validated cold thread/notification intent separately.
   * TODO: Refresh/remount detection, URL codecs, unsupported-browser policy. */
  initialize(url: URL): Observable<void>;

  /** Called after authoritative login admission, not mere credential discovery.
   * Resolve forced-password requirements before Home. Retire guest return layers;
   * preserve eligible pending thread targets, not stale account-scoped intents. */
  enterAuthenticated(): Observable<void>;

  /** Stop navigation admission and retire pending work before replacing the
   * terminal environment. Does not own logout or permit reuse of ended app data. */
  leaveAuthenticated(): Observable<void>;
  dispose(): void;
}

/** Preserve existing platform-specific notification authority and acknowledgement
 * contracts. Cold URLs, SW messages and native taps converge here after decoding.
 * TODO: Adapt the existing coordinator rather than duplicate its pending/retired
 * stores. No acknowledgement before successful admitted target handling. */
export interface NotificationNavigation {
  accept(intent: ThreadNavigationIntent): Observable<void>;
}
