# Reference-chain preview and tab architecture

Status: agreed design, deferred implementation. This work must not block the main chat Entry/source/transform/kernel migration. Method names below are proposed contracts, not existing APIs. Endpoint paths and wire schemas remain to be implemented.

## Scope and ownership

A reference preview and a reference tab consume the same reference-chain capability. The source returns data-layer messages directly, not a second presentation DTO or a `{ data }` wrapper. Presentation-derived values belong to components or Entry presentation calculation.

Reference lookup has separate local and server paths. When the main message comes from local cache, resolve its reference locally without automatic network fallback. When the main message comes from the server, the server also looks up its reference and returns the target or outcome keyed by the message's reference key. The reference source owns chain traversal through the repository; the kernel owns no requests or subscriptions.

Persist a returned preview target as an independent message with its own identity. Process its seq, single-target gap and terminal evidence without marking surrounding history intervals as covered. Subsequent cache loads resolve the reference by its key. Stale local evidence may briefly display syncing before a later update; this transition is accepted rather than hidden through mixed reference queries. Ordinary history's coordinated database/network policy is unchanged.

Do not persist a preview by rewriting authoritative message content. Cache retrieved target messages through the data layer and derive previews from those messages. Any future persisted derived-preview cache needs its own invalidation contract.

## Query contract

Proposed server operation: `queryMessageReferences(request)`.

Request fields:

- `threadId`: authorization and local lookup context.
- `anchor`: either a local `seq` or complete origin coordinates (`namespaceId`, `originSeq`). Reuse the existing message locator contract rather than inventing a numeric fallback.
- `includeSelf`: whether the starting message is included.
- `take`: maximum number of returned chain nodes, including self when requested.

The response describes ordered chain nodes, explicit terminal outcomes, and `hasMore`. It must distinguish a message, an unresolved origin target awaiting server synchronization, and a confirmed nonexistent target. An empty result alone does not identify these outcomes.

Traversal follows reference edges, not chronological adjacency or numeric sequence order. The API traversal order is starting node toward deeper references. The source presents resolved nodes in older-to-newer order for Chatbox. Never sort a reference chain by message sequence.

Usage:

- Inline preview: `includeSelf: false, take: 1`.
- Tab initialization: `includeSelf: true`; the selected target is the newest node.
- Older pagination: anchor the deepest resolved node with `includeSelf: false` to avoid duplicating the seam.
- Newer pagination: always exhausted (`hasNew: false`).

`hasOld` follows the API's `hasMore`. A short page is not evidence that the chain has ended. An unresolved origin gap blocks traversal but does not prove the chain is complete. The gap owns resumption at its target; it must not cause a competing spinner request for the same unresolved target.

## Proposed repository and source methods

These are method responsibilities, not an implementation or compatibility facade:

| Method | Responsibility |
| --- | --- |
| `queryLocalReferenceChain(request, signal)` | Read only local messages and stored gap/terminal evidence. Never supplement a short local result through the API implicitly. |
| `queryServerReferenceChain(request, signal)` | Query the server chain and persist independent target messages and explicit gap/terminal evidence. Also support references returned with server-fetched main messages, keyed by their reference keys. |
| `watchOriginReference(target, signal)` | Establish the backend synchronization subscription for one origin target. Reuse the existing gap subscription lifecycle. |
| `loadWindow(request, signal)` | Initialize a reference tab using the chain query and return the source-owned older/newer split plus history-edge evidence. |
| `requestOlder(anchor, take)` | Continue from the deepest resolved node, excluding that node; report data or an explicit boundary. The reference cursor is a locator, not necessarily a local seq. |
| `destroy()` | End source-owned work for the one-shot thread/tab binding. |

The future source must fit the main source contract after that contract is settled. Do not widen the current kernel or add compatibility layers solely to implement this deferred feature.

## Origin-only synchronization gap

Server synchronization is required only for origin references. Local seq queries do not create synchronization gaps and require no seq notification channel.

An origin gap is a single unresolved target identified by full origin coordinates and authorization context. It is not a fabricated local sequence interval. Reuse gap orchestration (subscription, request, retry, notification, cancellation), not an inappropriate interval representation.

Required order:

1. Establish the origin-target subscription before requesting the target.
2. Query the target through the repository.
3. If synchronization is pending, retain the subscription and show the gap.
4. On notification, query again and replace the gap with the resulting message or terminal outcome.
5. Resume deeper traversal when needed, according to `take` and `hasMore`.

Subscription establishment must close the notification race; simply constructing a lazy observable before issuing a request is insufficient. Backend support for subscribing before a local seq exists must be verified during implementation.

Abort or unmount cancels consumers. Account/thread generation checks must prevent stale results from publishing. Deduplication and deletion suppression remain data-layer responsibilities. A single-target cache write must not advance ordinary history coverage.

## Inline preview state

Reuse the ordinary message component to display one reference level; do not build a separate preview-message renderer or recursively expand references. Subscribe to tombs and updates for the preview target, not the referring outer message. Both events report a complete replacement Change. The owning Entry receives new previewData through transform and passes it back into the component; do not mutate a component-only copy while leaving Entry data stale. A target tomb replaces preview state with missing, never removes the referring outer Entry.

Both local and server queries return a resolved target or one of two unresolved domain outcomes: syncing or missing. Loading and failed are request/UI states, not additional server gap outcomes.

Only one reference level is displayed:

- `loading`: initial query in progress.
- `failed`: query failed; explicit retry is possible.
- `syncing`: server is synchronizing an origin target; retain its gap subscription.
- `missing`: server has confirmed that the target does not exist; terminal.
- `ready`: target available; render its preview.

A message with no reference has no preview; it is not a missing target. Local cache absence alone must not produce `missing`.

Only `ready` permits opening a reference tab. All other states perform no navigation and provide feedback. The requested initial behavior is a loading notice; state-specific failure/missing wording remains a UX refinement, not a reason to enable navigation.

## Reference tab and transform

Reuse the normal Chatbox kernel and synchronous rendering protocol. The selected reference target is newest; older loads follow its references. Hide the composer and allow Chatbox to fill the released area, using ordinary viewport resize handling.

Provide a reference-chain branch of the business transform, not a second kernel:

- Keep chain order and stable Entry identity.
- Render pending origin targets as server-synchronization gap Entries.
- Replace resolved gaps through the normal pure-data Change protocol.
- Do not apply ordinary consecutive-message album aggregation to reference nodes.
- Do not merge origin-target gaps with history interval gaps or edge spinners.
- Preserve anchor continuity through replacements.

## Implementation TODOs and safeguards

Deferred until the main ordinary-chat architecture is complete:

- Define and implement the server query endpoint and concrete wire union.
- Reuse existing locator types and actual database message types.
- Implement separate local/server chain queries and origin-only subscription-before-request; no implicit cache-miss network fallback.
- Return server-resolved references alongside main messages by reference key and persist their independent target/gap evidence.
- Route preview updates and tombs through complete Entry replacement and new previewData inputs.
- Define permission-denied outcomes without leaking inaccessible message content.
- Detect reference cycles and enforce bounded `take`/traversal limits; never represent these as perpetual synchronization.
- Handle deletion or authorization changes after a preview becomes ready.
- Wire component mount/unmount, retry, and one-shot binding cancellation.
- Implement reference-tab source, transform branch, routing, and composer-free layout.
- Add tests for cache hits, partial cache, includeSelf/count semantics, pagination seams, origin synchronization races, terminal absence, cancellation, cycles, and anchor continuity.

## Existing code to inspect during implementation

- [Message repository](../../web/src/app/services/message-repository.service.ts): `getMessageByOrigin` is local-only. `resolveHistoryAnchor` currently requests a history page with `take: 1`, caches messages without extending history coverage, and returns a local seq. It is not the new reference-chain API.
- [Source contract](../../web/src/app/lib/chat-box/cb-source.ts): currently under mainline migration; reference-chain cursor integration is deferred.

## Delivery order

First complete the main ordinary-chat data contracts, single-pass transform, kernel, and synchronous host rendering. This document reserves the reference-chain design only; it does not imply that its endpoint, source, notifications, or UI have been implemented.
