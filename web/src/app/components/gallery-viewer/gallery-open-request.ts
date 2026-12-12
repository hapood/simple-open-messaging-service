/** Component output: only currently openable message identities, after tomb consumption. */
export interface GalleryOpenIntent {
  readonly seqs: readonly number[];
  readonly selectedSeq: number;
}

/** Chatbox adds its live binding context before handing ownership to the global viewer. */
export interface GalleryOpenRequest extends GalleryOpenIntent {
  readonly threadId: number;
}

/**
 * TODO: Components retain openable seqs from their latest rendered data and consume
 * tombs against that filtered list. Never rebuild it from stale inputs on every check.
 * Do not emit after binding abort. Chatbox validates its binding before forwarding.
 * The global viewer queries these messages and owns its thread-filtered tomb stream.
 * Resolve selection by seq, not an index that changes when members are removed.
 * Multiple media within one message may need an additional stable attachment key;
 * do not infer one from a shifted array index.
 */
