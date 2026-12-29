# Gap-aware unread projection

Status: implementation in progress. This document records the agreed product direction and correctness requirements; individual implementation and validation results must be checked separately.

## Goals

Make server unread counts correct when reverse synchronization fills history below an already-published message head. Remove client-side optimistic count reconciliation and unread-mention attention. Retain message mention composition and rendering for future independent service-account notification features.

The server owns unread count and completeness. Clients render the committed server state, including a distinct syncing state. Historical reconciliation must not be interpreted as a new-message alert.

## Confirmed product decisions

- `unreadCount = -1` means the unread interval intersects recoverable missing history. Nonnegative values are exact under the count policy below. No other negative value is valid.
- Terminal/unrecoverable gaps do not make the count unknown. Count the available eligible messages; do not manufacture message rows or count missing sequence positions.
- Remove unread mention pointers, flags, badges, notification emphasis, and their computations. Preserve editor mention support and structured mention content/rendering. Visible-message mention emphasis is separate from unread attention and is not implicitly removed.
- Remove client optimistic unread arithmetic and active-thread badge suppression. Thread-list counts reflect server-committed progress.
- Keep local viewport read tracking, read submission, unread-boundary navigation, scroll anchoring, and optimistic message sending.
- Remove numeric badges from the chat header/back control and scroll-to-latest control. Retain navigation controls and update accessibility labels.
- Show exact badge values through 9999 and `9999+` above 9999. Never cap persisted or calculated counts.
- Own messages and drafts display a localized `Me:` prefix in direct and group conversations. A draft adds the localized `[Draft]` marker before its text. Other group senders use their selected profile name without contact aliases; fall back to account/domain. Other direct messages and system messages have no sender prefix.
- Never refill a selected preview from older entries. Show a localized withdrawal or moderation notice for a deleted conversation preview. Absent content uses the localized unread-count fallback for positive counts, otherwise an empty subtitle. Notifications independently use only the other-sender array and disappear at zero.
- Unknown count displays localized syncing presentation. Never format `-1` as a count.

## Count domain

For one account/thread projection:

- `L = max(lastReadSeq, clearedSeq ?? 0)`.
- `U = min(published messageEndSeq, messageVisibleThroughSeq ?? published messageEndSeq)`.
- The unread interval is `(L, U]`.

Count stored, nondeleted, other-sender messages eligible for this account within that interval. Preserve the existing treatment of message types and staged media unless a separate decision changes it. Media readiness changes must not count the same message twice. Split live-count eligibility from preview eligibility instead of changing a shared predicate indiscriminately.

`curSeq` can represent reserved sequence space and is not proof of stored or complete history. Likewise, reverse source progress is not a contiguous-history watermark.

A gap uses inclusive publisher coordinates. Translate it using its own `messageSeqOffset` before testing overlap:

```text
L < U && gap.endLocal > L && gap.startLocal <= U
```

Only recoverable gaps applicable to the account's visible unread interval make the count unknown. Unrecoverable gaps are complete for counting purposes. Namespace retirement/inactivation must have an explicit consistent lifecycle policy; it must not accidentally leave permanent syncing or silently invent coverage.

## Two-stage inbound commit boundary

Inbound processing has two distinct stages:

1. Submission receipts and self-message reconciliation/filtering.
2. Actual prepared-message persistence and synchronization coverage reconciliation.

Unread work belongs to the second stage, not receipt preparation. The second transaction must validate authorization, acquire the established locks, persist/resolve actual message states, and update gaps before deciding the resulting unread projection work. Count decisions must use committed-equivalent database facts inside that transaction, not the original network payload length or receipt count.

Do not confuse receipt-level filtering with per-recipient own-message exclusion. A message authored by one local account can still contribute to another account's unread count.

For deciding relevance, intersect actual changed local ranges with `(L, U]`; there is no separate first-round counting policy. However, coverage changes must also be considered: an empty or duplicate-only page can close a gap and restore an exact count without inserting any message.

The round boundary is the page/coverage commit, not completion of the entire historical recovery. Preparation may have committed receipts earlier; preserve idempotency across a failure between stages.

## Projection decision rules

| Change | Result |
| --- | --- |
| No message/count membership, coverage, or interval-boundary change affecting unread | Leave count unchanged |
| Relevant recoverable gap exists | Publish `-1` |
| Previously exact, coverage unchanged, eligible messages newly enter the published unread interval | Apply exact incremental delta |
| Relevant coverage changes, or unknown becomes complete | Recheck the entire unread interval; if complete, fully recount |
| Read advances while count is exact | Subtract eligible messages in the newly read portion of the published interval |
| Read advances while count is unknown | Check remaining interval; preserve unknown or fully recount when complete |
| Forced backward read | Recheck newly exposed interval and completeness; add eligible interval count only when exactness is established |
| First effective deletion of a counted unread message | Decrement exactly once when exact; preserve unknown otherwise |
| Clear/history visibility/block lifecycle changes | Re-evaluate interval and completeness under the same policy |

Never perform arithmetic on `-1`. A full recount cannot publish a number while a relevant recoverable gap remains.

Remove the existing read-position behavior that clamps a read forward to the end of a recoverable history gap. Retain genuine authorization and visible-upper-bound checks.

### Same-head reverse updates

Reverse fills can change count, completeness, or preview without advancing `messageEndSeq`. They must still produce a new account thread-feed version when published state changes. A syncing-to-exact transition is a state change even with an unchanged content head.

The sentinel is a count state, not a durable work identifier. Existing head-only fanout admission, coalescing, yield, early-return conditions, and update predicates cannot alone prove that all coverage changes will be projected. The implementation must provide durable admission and idempotent consumption for same-head coverage/count changes, including empty-page closure and exact-to-exact corrections.

Prefer reuse of existing durable-task and checkpoint infrastructure when sufficient. Do not require a new business-state column merely to represent syncing, but do not assume the unread constraint is the only necessary storage/protocol change. Decide task revision/checkpoint semantics before implementation and validate coalescing races.

### Implemented revision fence and current optimization boundary

The initial implementation adds `MessageThread.unreadRevision` and the consumed `AccountThreadState.unreadRevision`. With matching revisions and an exact count, normal publication and read movement use interval arithmetic. Coverage mutations, reverse membership changes, and effective deletions invalidate the thread revision; the next account operation recounts and commits its consumed revision atomically. Revision-only bookkeeping does not advance the client feed.

This is deliberately conservative and is not the fully optimized no-gap algorithm: a deletion or reverse insertion may cause a full recount even when no gap changed, and invalidation is thread-wide. Exact incremental deletion requires durable per-change membership accounting or an equivalent transactional mechanism. The implementation must not claim that deletion currently executes a literal `-1` update. PostgreSQL execution and large-interval performance validation remain required.

### Deletion correctness

Base deltas on effective membership in the counted set, not the number of received deletion events. Cover:

- deletion before initial recipient projection;
- deletion after projection and before read advancement;
- tombstone arrival before original message;
- duplicate local/federated tombstones;
- full recount followed by replay of an older deletion task;
- deletion of own, already-read, cleared, or invisible messages;
- staged media promotion after deletion.

The deletion transition and its count accounting need a transactional or durably versioned boundary. A task carrying only a message head is not sufficient evidence that a subtraction is still due.

## Preview selection and presentation

Preview relevance is independent of unread relevance. An already-read message can still be the selected preview, and a deletion can invalidate it without changing count.

For ordinary inserted candidates, compare the maximum eligible local sequence against the selected preview sequence. A reverse fill below the selected maximum must not replace it. Candidate eligibility is evaluated after actual persistence, including pending tombstone consumption. No first-round distinction is required.

Maximum comparison alone is not enough for deletion, clearing, or visibility changes: explicitly invalidate the selected preview when its source becomes unavailable. Do not select an older retained candidate as replacement merely because the newest candidate was removed.

Presentation priority:

1. Unknown count: localized syncing presentation.
2. Exact count and selected conversation preview: localized content with the sender rules above, or a localized deletion notice in the same slot.
3. Exact positive count and invalid/absent selected preview: localized `N unread` fallback.
4. Exact zero count and invalid/absent selected preview: empty thread-list subtitle; no message notification.

Zero count always removes the message notification, even if a valid read preview remains available for the thread list. The implementation currently retains one selected reference per array: `previews` for the list and `notificationPreviews` for notifications. Requests accept `previewCount` zero or one; no old three-preview request compatibility is retained.

Use structured preview kinds and parameters for media/system placeholders instead of recognizing English marker strings. Localize in the consuming client. Literal user text such as `[Photo]` must remain literal. Cover photo, video, file, file-set counts, voice, forwarded history, system placeholders, syncing, and unread count fallback across Web and native notifications.

## Sender identity and names

Resolve group preview senders through the existing revision-aware profile mechanisms using publisher namespace, profile namespace, account, and profile revision. Do not join by a bare account string or fetch an arbitrary latest revision.

- Group sender prefix: profile name, then account/domain fallback; no personal-contact alias.
- P2P preview: only own messages and drafts receive a localized self prefix.
- Conversation title: existing conversation-alias precedence, independently of sender prefix.
- System messages: localized system presentation rather than a raw `$system` sender label.

Group notification sender resolution follows profile identity rather than applying a contact alias. A list-only preview change does not trigger a notification.

## Client contract and notifications

Decode the wire/storage sentinel immediately into a presentation state equivalent to `syncing | known(count)`. Validators accept only `-1` or nonnegative integers. Never add sentinel values to app/title/OS badge totals.

Remove derived optimistic count columns/calculations where no longer needed, along with mention attention state. Preserve local read progress for read submission/navigation and appropriate notification suppression, not numeric count correction. Feed versions remain the authority for rejecting stale snapshots.

Update Web foreground consumption, Web Push, Rust synchronization, Rust notification decisions, and thin native adapters together. Rust owns native interpretation; platform adapters render explicit commands.

Notification admission is triggered by an actual preview update or synchronization completion, not by every intermediate count change. Every second-stage round checks the preview; there is no first-round special case. A round with unchanged preview and unfinished synchronization does not trigger a notification. Completion publishes the final presentation, removing the card when the exact count is zero. Read/zero-count convergence must also remove obsolete cards without creating a new-message alert. Never accidentally remove a card merely because `-1 <= 0`, format a negative count, or create an alert on every page commit.

### Live consumption versus reconstruction

Chatbox reads use the platform foreground observation. Browser pages require document visibility and focus. Native renderers require visibility and a visible, focused host window, not DOM focus. A focus loss invalidates outstanding window samples; focus recovery schedules a new visible-row check. The foreground observation alone never advances the read cursor.

Message notification delivery queries the active Chatbox for the current login at presentation time. The browser worker asks the visible, focused active page via a one-shot MessageChannel. Native Rust owns host focus and requests the active Chatbox identity from the renderer, not WebView DOM focus. Neither host persists the selected thread. A focused match removes the corresponding message card without changing unread counts or acknowledging reads. Other threads and request cards remain eligible. If a foreground query cannot be resolved within 500 ms, skip positive message presentations for that batch; removals and request updates still run. Discard late or superseded replies.

Notification consumers pass an explicit live/reconstruction context. Live delivery may alert for a genuinely new incoming thread even when no prior local row exists. Reconstruction is silent and updates existing cards only. A missing previous row is not by itself evidence of reconstruction. UI mount-animation suppression is independent of notification admission.

Known provenance limitation: an exact-to-exact historical tail published above the previous head can resemble live traffic in the current feed contract. Explicit reconstruction callers and syncing completion are suppressed, but the feed does not contain source provenance sufficient to classify every such tail. Do not claim universal historical-alert suppression without validating or extending that contract.

## Badge and animation

Use a compact, low-emphasis pill rather than a red attention dot. Suggested visual baseline: integer 18px height/line-height, 11px font, horizontal padding, low-saturation theme surface; muted conversations use a neutral variant.

- Known positive count: formatted number, capped only visually.
- Known zero: hidden.
- Syncing: compact sync indicator with subtle opacity breathing.
- Reduced motion: no breathing or scale animation.

Replace the unread number's cube-flip animation with a restrained scale cue. Do not delete unrelated users of the shared flip counter.

Commit ordering and keyed-row placement first, then start the inner badge animation in a render-completion hook. A synchronous state mutation does not guarantee committed DOM placement. No arbitrary timeout is needed. Do not animate CDK's positioning transform, replay old cues on virtualized remount, or alert for bootstrap/history reconciliation. Cancel superseded animations and clean up on destruction.

Remove chat header/back and scroll-to-latest numeric badges, including numeric accessibility descriptions. Preserve latest/unread-boundary navigation and scroll behavior.

## Migration and implementation boundaries

Add a new SQL migration; do not rewrite deployed base SQL.

Expected changes include:

- allow `unreadCount >= -1` in SQL and Drizzle;
- remove unread-mention column, constraints, SQL writer dependencies, and wire fields;
- update history-clear/block triggers to the same gap-aware live-count policy;
- introduce or adapt durable same-head projection work semantics;
- recalculate existing counts under the new semantics and publish changed snapshots through the normal feed allocator;
- update shared types/validators and Web/native cache schemas as required;
- remove optimistic count and mention-attention projections;
- migrate preview representation if structured localization is adopted.

Keep generic durable-task infrastructure domain-independent. Put reusable count/completeness rules in the message domain, not only in a task handler. Preserve transaction authorization checks, canonical lock ordering, and per-account atomic feed publication.

## Validation gates

Validate durable same-head work revision/coalescing semantics during implementation. Notification admission follows preview changes or synchronization completion, rather than a special first-round event. Preserve message-level mention rendering/emphasis independently of removed unread attention. No legacy protocol compatibility or historical data backfill is required; SQL structural changes still use new migrations.

A read-only admission audit confirmed that both production inbound message commit callers admit projection work after coverage reconciliation, including empty pages and terminal-gap transitions. Equal-head pending coalescing resets the recipient checkpoint; a scheduler claim winning the conditional pending update causes admission of an independent successor. This is a code-review result, not a substitute for executed transaction-race tests.

PostgreSQL-backed tests must cover:

- same-head reverse fill, empty-page closure, duplicate-only closure;
- different gap offsets, multiple gaps, and gaps outside the published unread interval;
- terminal gaps ignored for completeness;
- exact-to-unknown, unknown-to-exact, and exact-to-exact changes;
- read crossing the last gap, backward read exposing a gap, clearing and visibility changes;
- concurrent read, insertion, deletion, recount, and task retries;
- receipt-stage success followed by second-stage failure/retry;
- authorization epoch changes during a network round;
- every deletion ordering listed above;
- maximum preview selection, invalidation without older fallback, and deleted-before-arrival candidates.

Client tests must cover sentinel validation, stale-feed rejection, server-only counts, local read submission preservation, zero-card removal, silent history reconciliation, profile namespaces/revisions, absence of group sender aliases, literal marker text, localization, 9999/10000 display boundaries, accessibility, virtualized animation timing, and reduced motion.

## Friend-request head snapshot audit

A positive P2P relationship intent carries the publishing server's current stored non-SYSTEM `MAX(Message.seq)` and its local deletion head. This is not `curSeq` (which includes system messages and reserved sequence space), and it is not a promise of freshness at the receiving server's later acceptance time. Acceptance/confirmation republishes the current local head; later content-head events advance synchronization targets.

Keep publisher coordinates separate from receiver-local sequence coordinates. Never copy an incoming request head directly into local `lastReadSeq`.

The audit found that repeated same-round requests and REQUESTED-to-ACCEPTED promotion can publish a freshly queried head while leaving the local authored intent head stale. The fix must keep locally persisted and published positive-intent heads consistent under the existing thread lock, without replacing remote-authored heads or changing group intent semantics. A head-only refresh must not reset request round timestamps, expiry, note, or selected profile revision.

## Source reference map

- `src/federation/federation-inbound-message-preparation.service.ts`: receipt preparation boundary.
- `src/federation/federation-inbound-message-commit.service.ts`: actual writes and current head-based fanout admission.
- `src/federation/federation-thread-reverse-round-executor.service.ts`: reverse page transaction.
- `src/federation/federation-thread-sync-state.service.ts`: reservation, offsets, gaps, progress.
- `src/message/thread-feed-head.writer.ts`: count/preview/mention projection.
- `src/message/thread-read-position.service.ts`: read interval accounting and gap clamp.
- `src/message/thread-fanout-task.ts`: admission/coalescing/yield semantics.
- `src/message/thread-fanout-progress.service.ts`: account projection/checkpoint boundary.
- `src/message/deleted-message.service.ts`: idempotent deletion facts and pending tombstones.
- `database/migrations/0000_base.sql`: current eligibility/count functions and triggers.
- `shared/thread-attention.ts`: shared optimistic count and mention contract.
- `shared/message-preview.ts`: current English preview markers.
- `web/src/app/services/webdb-storage.ts`: browser derived attention projection.
- `web/src/app/services/unread-presentation.service.ts`: active-thread suppression.
- `web/src/app/services/push-thread-sync.ts`: background count reconciliation.
- `web/src/app/components/thread-list/`: list presentation and ordering.
- `src-tauri/src/native_db/attention.rs`: Rust count reconciliation and validation.
- `src-tauri/src/native_db/notifications.rs`: native sender resolution and notification synchronization.
- `src-tauri/src/native_db/notifications/content.rs`: native notification copy and removal policy.
