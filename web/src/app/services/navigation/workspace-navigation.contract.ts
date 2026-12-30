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
  /** Reuse the mounted thread in either presentation mode. Explicit opens may
   * update the display read position; switching does not. */
  openThread(threadId: number, options?: WorkspaceOpenOptions): Observable<void>;

  /** Every explicit open creates a new search, even for identical conditions.
   * Editing a mounted search changes its conditions, not its tab identity. */
  openSearch(conditions: SearchConditions, options?: WorkspaceOpenOptions): Observable<void>;

  /** Resolve the target within its authorized root bundle. */
  openForward(target: ForwardTarget, options?: WorkspaceOpenOptions): Observable<void>;

  /** Select a mounted tab without reopening it. Evicted tabs are not switch targets. */
  switch(tabId: TabId): Observable<void>;
}

// TODO: Replace legacy open intent ('replace' | 'tab' | 'switch') dispatch with
// these methods and one application navigation owner. Switching only activates;
// opening may apply domain-specific initial positioning. Preserve that distinction.
// Selection is independent of tab presentation and may be empty.
// Active thread, current search conditions and forward locator each replace the
// display URL. Never encode tab mode/list, pool state, readSeq or closure caches.
// Search initialContent is an admission/restoration input, not the live URL source:
// serialize current conditions from the active search owner, including edits.
// Define validated URL codecs before removing legacy deep-link parsing. URL data
// is not authorization; retain notification identity and forward access checks.
