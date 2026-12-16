import type { Observable } from 'rxjs';
import type { TabId, WorkspaceTabContent } from '../workspace-tab';

/** Explicitly request tab presentation; absence follows the current mode. */
export interface WorkspaceOpenOptions {
  readonly tab?: true;
}

export type SearchConditions = Pick<
  Extract<WorkspaceTabContent, { kind: 'advanced-search' }>,
  'person' | 'initialContent'
>;
export type ForwardTarget = Pick<
  Extract<WorkspaceTabContent, { kind: 'forward' }>,
  'rootBundleId' | 'bundleId'
>;

/** Target contract only; no implementation/provider is wired yet.
 * Cold subscriptions admit navigation. Completion means navigation committed,
 * not that message loading finished. Cancellation cannot undo committed changes.
 * Workspace owns descriptors and pool acquisition; this entry owns neither a
 * second tab registry nor a second Chatbox cache. */
export interface WorkspaceNavigation {
  /** Reuse an existing thread tab/instance before creating content. In non-tab
   * mode replace the current slot (or create slot zero); acquire hosts from pool.
   * Resolve display read position in the owning domain, never fabricate it here. */
  openThread(threadId: number, options?: WorkspaceOpenOptions): Observable<void>;

  /** Every explicit open creates a new search, even for identical conditions.
   * Editing a mounted search changes its conditions, not its tab identity. */
  openSearch(conditions: SearchConditions, options?: WorkspaceOpenOptions): Observable<void>;

  /** Reuse the same forward content by its established bundle identity. Root
   * context remains an authorization/loading input, not a separate tab identity. */
  openForward(target: ForwardTarget, options?: WorkspaceOpenOptions): Observable<void>;

  /** Look up the existing tab in either mode; missing targets fail, never open.
   * Restore an evicted host without replaying explicit-open positioning effects.
   * In non-tab mode move the target to index zero without enabling tab mode.
   * Tab-mode exit normally already retained only one tab; empty lists are valid. */
  switch(tabId: TabId): Observable<void>;
}

/** Owners submit integer deltas, not absolute depths or per-owner registrations.
 * The executor tracks total business depth and already-applied browser movement.
 * Negative totals are errors; zero is a no-op. Stub/page layers are separate.
 * TODO: Wire owners and implement serialized browser mutation/Back accounting. */
export interface NavigationDepth {
  adjust(delta: number): void;
}

// TODO: Replace legacy open intent ('replace' | 'tab' | 'switch') dispatch with
// these methods and one application navigation owner. Switching only activates;
// opening may apply domain-specific initial positioning. Preserve that distinction.
// Active selection: selected tab in tab mode, tabs[0] otherwise, absent if empty.
// Active thread, current search conditions and forward locator each replace the
// display URL. Never encode tab mode/list, pool state, readSeq or closure caches.
// Search initialContent is an admission/restoration input, not the live URL source:
// serialize current conditions from the active search owner, including edits.
// Define validated URL codecs before removing legacy deep-link parsing. URL data
// is not authorization; retain notification identity and forward access checks.
