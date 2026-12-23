# Quote-chain preview and tab architecture

Ordinary history returns message content with quote coordinates. It does not fetch preview targets on the backend. The client decodes each reference into an optional `SourceMessage.quoteTarget`. A message without an edge has no preview. Inline preview and the reference tab can use the same lookup contract, but the tab never hydrates inline previews or recursively mounts preview requests.

## Query contract

`POST /api/v1/message/quote-chain` takes `{ threadId, target, take }` (see [wire contracts](../../shared/quote-chain.ts)).

- `threadId` scopes authorization, visibility, and message identity.
- `target: HistoryAnchor` selects either a local `seq` or complete origin coordinates (`namespaceId`, `originSeq`). An optional origin `localSeq` hint does not override the coordinates.
- `take` is an integer from 1 to 50. The target is always the first item and counts toward this limit. If it cannot be resolved, the first item is an explicit outcome for that target.

The API follows quote edges from the requested target toward deeper references. It checks each row's visibility before returning it or following its edge. A blocked, deleted, inaccessible, or confirmed absent target ends the chain with `missing`. A remote origin awaiting synchronization yields `syncing` and `hasMore: true`. A resolved message without a quote ends the chain normally. Track both local and origin aliases to stop cycles, including at a page boundary.

`QuoteChainSource` returns pages in Chatbox order, deepest first and requested target last. Never sort by sequence. `hasMore` is explicit edge evidence; a short page alone is not evidence of exhaustion.

## Local and server reads

- `queryLocalQuoteChain(request, signal)` follows cached messages and stored outcomes only. A cache miss returns the available prefix with `hasMore: true`, possibly empty, not `missing`.
- `queryServerQuoteChain(request, signal)` validates the target and successive edges before committing sparse messages and explicit terminal evidence. Reconcile committed rows by identity, not array position. A suppressed row cuts off its entire deeper branch.
- Store target messages independently. Never rewrite the referring message with derived preview content or extend ordinary history coverage from sparse writes.
- Binding teardown cancels requests and tomb subscriptions. Consumer cancellation detaches individual reads. The Chatbox kernel owns neither requests nor subscriptions.

## Inline preview

Resolve just the referring message's `quoteTarget` with `take: 1`. A preview displays one level only. Loading and failure are UI states, not domain outcomes. A target tomb makes the preview missing without removing its referring message. Only a resolved target can open a reference tab.

## Reference tab and transform

The selected message is newest. There is no newer pagination or composer. Use the normal Chatbox kernel with a chain-specific transform, stable Entry identities, and no chronological album aggregation.

1. Mount an initial `quote-chain-window` for the selected local target. Window and spinner demands first read locally. On an empty uncovered result the demand queries the server for the same target; otherwise show the available prefix immediately.
2. For a resolved page with `hasMore`, mount a top spinner for the **deepest resolved message's `quoteTarget`** (`items[0].message.quoteTarget` in Chatbox order). This starts at the next unseen target without reading or duplicating the seam. Keep the thread and page size unchanged.
3. Apply a spinner result only on a matching top-spinner check while active and not highlighting. Keep ordinary changes pending during motion or highlighting. Preserve the captured anchor and existing row identities when prepending. Retain pending work across inactive periods and failed renders.
4. Render a terminal `missing` without further demand. A `syncing` item instead owns a single origin gap; never mount a competing spinner for it.

## Origin synchronization

An origin gap is one unresolved target, not an ordinary history interval or a fabricated local sequence. Subscribe to `GET /api/v1/message/quote-origin` (`quote-origin` SSE event) for its thread and origin coordinates before requerying. After readiness or notification, request the gap target itself. A still-pending result retains the same mounted gap and subscription to avoid a retry loop. Resolution replaces the gap with the returned page using the normal change protocol. Further continuation follows the deepest resolved edge as above. Unmount or binding abort releases the subscription.
