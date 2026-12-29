/** One fixed record per account cache. Null means that coordinate has not been observed.
 * Request IDs are decimal PostgreSQL bigint strings, never JavaScript numbers. */
export interface AccountState {
  selfProfile: AccountSelfProfile | null;
  selfIdentity: { account: string } | null;
  composerDrafts: AccountComposerDraft[];
  threadFeedCursor: number | null;
  stateFeedId: number | null;
  stateFeedFullThrough: number | null;
  stateFeedTarget: number;
  profileNamespaceChangeEndId: number | null;
  intentRequestEndId: string | null;
  intentRequestReadId: string | null;
  intentRequestOptimisticReadId: string | null;
}

/** Self account facts only. Display content belongs to the revision-keyed profile store. */
export interface AccountSelfProfile {
  id: number;
  account: string;
  isGroup: boolean;
  namespaceId: number;
  profileRev: number;
  isDeleted: boolean;
}

export interface AccountComposerDraftQuote {
  seq: number;
}

export interface AccountComposerDraft {
  threadId: number;
  /** Canonical SOMFP PURE_TEXT body string (escaped text + somfp:// entities). */
  text: string;
  quote?: AccountComposerDraftQuote;
  updatedAt: number;
}
