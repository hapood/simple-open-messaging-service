export type TabId = string & { readonly tabId: unique symbol };

/** Rebuild inputs captured on explicit open/reopen, not live Chatbox/composer state. */
export interface QuoteChainTabContent {
  readonly kind: 'quote-chain';
  readonly threadId: number;
  readonly seq: number;
  readonly recordKind: 'chat' | 'group';
}

export type WorkspaceTabContent =
  | QuoteChainTabContent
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

// TODO: Capture these inputs in workspace open intents and rebuild evicted Chatboxes
// through their type-specific content inputs. Mounted Chatboxes retain runtime state.
// One mixed pool holds all types. Only a chat candidate can bind another thread;
// search/forward replacement destroys and recreates the component even for the same
// type. Selecting an existing mounted tab does not perform cross-content replacement.
// No DOM/renderId anchors, scroll offsets, draft copies, result pages or closure
// cache in tab records. Composer draft ownership remains independent.
// Forward fetch currently takes only the root ID and returns accessContext; retain
// that response context for assets, never treat its threadId as chat identity.
// Audit backend nested-ID authorization before reducing root+target to a single ID.
// Search edits stay in the search Chatbox; rebuilding after eviction uses initialContent.
// Pool host reuse for new content creates a NEW tab identity, never retargets an old
// tab. Opening an existing thread tab from the thread list updates its initial read
// position and uses that tab's assigned host, not the oldest pool candidate.
// Ordinary tab selection only activates: no initial-value rewrite or navigation.
// Explicit thread reopen submits the conversation Chatbox's display read-position
// change then uses its shared jump method. Mounted seq: apply before scrolling.
// Unmounted seq: reloadWindow using the existing source/scroller, not a new binding.
// An evicted tab needs a Chatbox; an unbound conversation Chatbox needs new binding
// capabilities. Neither case introduces a separate scene lifecycle.
// A display read-position change is not a server read acknowledgement.
