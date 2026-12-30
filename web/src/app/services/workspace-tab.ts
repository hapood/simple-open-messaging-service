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
  | Omit<import('./workspace-page').ForwardWorkspacePage, 'closure'>;

export interface WorkspaceTab {
  readonly tabId: TabId;
  readonly content: WorkspaceTabContent;
}

// A committed tab owns one mounted host. Eviction removes both; reusing a
// conversation host for another thread creates a new tab identity. Drafts,
// scroll state and authorized forward closures stay with their runtime owners.
