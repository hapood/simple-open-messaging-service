export type TabId = string & { readonly tabId: unique symbol };

/** Rebuild inputs captured on explicit open/reopen, not live scene/composer state. */
export type WorkspaceTabContent =
  | {
      readonly kind: 'chat';
      readonly threadId: number;
      /** Display restoration boundary; live read reporting does not rewrite it. */
      readonly readSeq: number | null;
    }
  | {
      readonly kind: 'advanced-search';
      readonly person: { readonly account: string; readonly namespaceId: number } | null;
      readonly initialContent: string;
    }
  | {
      readonly kind: 'forward';
      /** Current nested-view protocol fetches the authorized root closure. */
      readonly rootBundleId: string;
      readonly bundleId: string;
    };

export interface WorkspaceTab {
  readonly tabId: TabId;
  readonly content: WorkspaceTabContent;
}

// TODO: Capture these inputs in workspace open intents and rebuild evicted hosts
// through typed scene bindings. Existing hosts retain their own runtime state.
// No DOM/renderId anchors, scroll offsets, draft copies, result pages or closure
// cache in tab records. Composer draft ownership remains independent.
// Forward fetch currently takes only the root ID and returns accessContext; retain
// that response context for assets, never treat its threadId as chat identity.
// Audit backend nested-ID authorization before reducing root+target to a single ID.
// Search edits stay scene-local; rebuilding after eviction uses initialContent.
// Pool host reuse for new content creates a NEW tab identity, never retargets an old
// tab. Opening an existing thread tab from the thread list updates its initial read
// position and uses that tab's assigned host, not the oldest pool candidate.
// Ordinary tab selection only activates: no initial-value rewrite or navigation.
// Explicit thread reopen submits the scene's display read-position change then uses
// the same jump method as scene-local navigation. Mounted seq: apply the change
// before scrolling. Unmounted seq: reloadWindow using the existing source/scroller,
// not a new binding. Only absent/unbound hosts need fresh scene capabilities.
// A display read-position change is not a server read acknowledgement.
