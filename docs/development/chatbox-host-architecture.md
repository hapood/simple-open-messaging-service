# Typed Chatbox and workspace architecture

## Status

The migration notes below are historical. For the current workspace, these rules
supersede references to slots, separate tab caches and activation-driven rendering:

- Each committed tab owns one mounted host. Disabling tabs changes presentation,
  not retention. The pool tracks ownership, not recency. At capacity, Workspace
  considers hidden hosts in tab order; only conversation hosts can change bindings.
- Opening prepares a cancellable first frame before commit. If every host is
  visible, the outgoing pane remains mounted until commit. Switching to a mounted
  tab is synchronous and cancels pending work.
- `active` is global focus, `show` is pane visibility, and `idle` suspends work.
  Hidden non-idle tabs can transform messages but do not follow the latest head.
- Composer sessions belong to panes. Temporary avoidance preserves the binding;
  detach commits drafts. Read-only panes never take over another pane's editor.
- Local window reads report cache gaps without changing sending tasks. Mounted
  skeletons request windows; edge spinners and interior gaps own separate demand.

## Ownership

| Owner | Responsibilities |
| --- | --- |
| Workspace | Own tab recovery descriptors, navigation and Angular component creation; activate targets; own interruptible show/hide motion |
| Mixed Chatbox pool | Store actual refs in usage order; find refs and oldest candidate; explicit removal/destruction; no activation or panel-state mirrors |
| Typed Chatbox component | Binding, activation, cancellation, header/content, Entry list, registered change dicts, independent checks, three-node traversal, render/position transactions and local jumps |
| Source | Raw data queries and network orchestration, consumer cancellation |
| Relative scroll player | Signed velocity/displacement, target/recovery motion and operation completion; no Entry list, change dicts or history queries |
| Header | Chatbox-type-specific information/actions and binding-scoped consumers |
| Composer | Workspace-relative presentation, platform-neutral binding/input/height contract, disabling and avoidance; no cube flip |
| Global outbox | Durable sends across all threads, independent of host lifetime |

Conversation (direct/group), search and forward are distinct Chatbox component
types in ONE mixed pool, not interchangeable Chatboxes inside a generic shell.
Existing content uses its assigned Chatbox. When capacity requires a candidate,
choose the least recently used ref. Rebind only when both candidate and target
are conversation Chatboxes. Otherwise destroy the candidate and create the required
type; search/forward do not support cross-content reuse even for matching types.
A reused component for new content belongs to a new tab identity, not a retargeted
old tab. Tab order and pool recency are independent.

Forward and search must not use fake thread IDs or claim ordinary history coverage.
Chatboxes render their Entries through Angular `@for` keyed by `renderId`; internal
child decomposition does not create an additional mandatory lifecycle layer. There is no manual
message DOM renderer, second display list or kernel height model.

## Public commands

The initial contract is in
[`chatbox-host.contract.ts`](../../web/src/app/components/message-thread/chatbox-host.contract.ts).

- Type-specific binding operations accept the actual content inputs. Reopening the
  same bound content navigates without resetting capabilities. Conversation reuse
  for another thread ends the old binding before creating new capabilities.
- `unbind()`: abort binding-owned work and retain mounted presentation. This is
  `preDestroy`, not a pending request for actual destruction.
- `activate()`: claim global active ownership. Repeated activation is idempotent.
- `destroy()`: terminal resource cleanup; workspace destroys the Angular component
  ref. Normal Angular destruction must also perform terminal cleanup.

Common lifetime commands have no universal `threadId`. Conversation Chatbox's
binding input owns its thread identity. Source, player operations, checks and header
consumers share one binding abort lifetime. A later bind creates fresh capabilities,
never revives aborted work, and establishes its own initial state.

## Activation

The global activation service stores the Chatbox's stable read-only info signal
reference. Info derives from bound content; it is not copied into registration.
Setting active assigns that reference directly. Deactivation clears it only if
identity still matches. Unbind clears binding info and releases its own activation;
destruction also unregisters. No second writable foreground state belongs in the
pool or kernel. Workspace finds its active instance by matching references within
this pool, not by threadId, selected tab, motion phase or broadcast deactivation.

Activation does not wait for source readiness or animations. Workspace visibility
is not an additional test for activation. Explicit unbind deactivates the host;
terminal destruction releases registration. Both operations must only relinquish
their own ownership, never a newer owner's registration.

The host projects its own active signal to layering and visibility: active hosts
are in front, visible and interactive; inactive hosts are behind, hidden and inert.
Z-index alone is insufficient: background hosts must not receive pointer or keyboard
focus. Deactivation does not unbind or cancel subscriptions, and CSS visibility
must not become a lifetime signal. Workspace must not keep a second writable
front-slot/foreground ownership state.

Non-tab exit is distinct from switching to a sibling. Workspace owns the outer
exit animation; an explicitly unbound preDestroy host retains its last visual
presentation for that animation, despite relinquishing active ownership. This
presentation-only retention grants no input or business activity and is not a
second active flag. Animation completion does not destroy the retained view.

Composer presentation follows a change of active host identity, not every
click or navigation. Its termination command is `dismiss()`, distinct from host
`unbind()`/preDestroy and temporary avoidance. There is no cube flip. Disabled, blocked, read-only and selection states do not
suppress binding changes. Non-composing Chatboxes have no send capability.

## Pool and exit behavior

- Reopen existing bound content: activate and deliver a Chatbox navigation intent.
- Reopen a retained preDestroy host: bind fresh capabilities, then activate.
- Non-tab workspace exit: unbind, retain mounted DOM for the exit animation and
  later reuse. Animation completion does not destroy or clear the host.
- Leave tab mode: retain the actual active instance and explicitly destroy others.
  If no instance is active, retain none.
- Close a tab, evict an instance, reset account or destroy the workspace: explicit
  terminal cleanup and Angular ref destruction.

The same host cannot display an old exit and new content simultaneously. Workspace
owns layer allocation and animation interruption; it must not add delayed cleanup
that can destroy a reused host.

## Navigation and rendering

Workspace owns navigation composition: consume open intents, resolve content
identity, select/create the host, bind when needed, activate and deliver a local
positioning target. Content components do not select hosts, manipulate navigation stacks or
compose cross-Chatbox navigation. Forward nested-open and search result-open actions
emit intents to workspace.

Local positioning is separate from binding. Reopening the active host must not
reset its mounted window or recreate the composer session.

For an unread target already mounted, update the unread boundary and pending
navigation, mark dirty, and let the active Chatbox run the normal render transaction.
After rendering, use the existing scroll player to place the unread anchor at 50%
of viewport height, clamped to scroll bounds. For an unmounted target, source
queries a new window and the Chatbox builds it; do not recreate the whole host.
Validate binding lifetime and navigation generation before publishing query results.

The Chatbox owns synchronous traversal, Angular rendering and relative positioning with
reentry protection. `scrollToMessage(seq, onComplete)` accepts a required callback
reporting completion or cancellation and only positions mounted content. Chatbox's
`loadWindow(target, onComplete)` accepts a required window-operation callback for
success, cancellation or failure. Initial binding and later unmounted jumps use
that same operation; success follows application, Angular render acknowledgement
and positioning, not just the source query. `jumpTo(target)` is the shared Chatbox
navigation entry, not a boolean-returning compatibility wrapper. Highlight remains
a separate change submitted after successful completion. `applyChanges` has no independent completion
callback. Do not add a deferred reanchor timer or independent scheduler. Initial
unread boundary remains separate from live read progress. Foreground browser
read checks coalesce over 100ms after activation, layout commits and motion
settlement. Hit-test the effective viewport bottom and validate the Entry identity.
Only structural hits walk back to a visible message. No hit means no report;
submit through Conversation without changing the server-owned badge locally.

Each operation settles once. Release its operation ownership before invoking its
callback so reentrant navigation cannot settle a successor. Validate binding and
navigation identity; replacement, user interruption and binding abort cancel the
operation. Geometry compensation does not cancel it or consume travel distance.
Stopping overscroll recovery is not successful arrival at a navigation target.

A successful jump or initialization may submit a separate `highlight` change with
only the target seq. This is a one-shot paint trigger, admissible during scroll
animation without trimming, regrouping or loading a window. Resolve mounted Album
members as well as single messages. The component owns replay and restoration of
normal styling; there is no host show/clear protocol, expiry timer or clear token.
Cancelled or superseded operations cannot trigger a highlight. Repeated requests
for the same seq must still be delivered as triggers, not lost to value equality.

Explicit reopening from the thread list updates the existing tab's initial read
position, submits the display-boundary change and uses the same Chatbox jump method.
If the target is mounted, apply the change before scrolling. Otherwise reload the
window through the existing source and scroller; neither is recreated. Ordinary
tab switching only activates and does not rewrite read position or trigger a jump.
These callbacks report operation outcomes only; they do not activate or destroy
hosts.

## Typed Chatbox composition boundaries

There is no generic scene contract or shell containing interchangeable content scenes. Each Chatbox
type owns its binding and content implementation. Conversation rebind creates fresh
binding-owned source and player operations. Unbinding stops work while retaining DOM; Angular owns
content replacement and child destruction. Pool never manually destroys Entry children.

Extract responsibilities from the current monolithic Chatbox in these groups:

| Destination | Move together |
| --- | --- |
| Each typed Chatbox | Public lifetime commands, registration, binding abort authority and retained DOM |
| Conversation Chatbox | Viewport/content, source ownership, Entry list, registered change dicts, checks, traversal, synchronous rendering and local positioning |
| Conversation provider/header | Conversation metadata, permissions, unread/read capabilities, thread-derived send presentation |
| Conversation interaction capabilities | Selection Map, copy/forward actions, gallery intents and composer send dispatch |
| Forward Chatbox | Authorized bundle fetch, response access context and nested-open intents emitted to workspace |
| Search Chatbox | Search person/initial content, sparse results and result-open intents emitted to workspace |

Conversation Chatbox owns exactly one selection Map. Internal component extraction
must not introduce another selection store or a generic shell-owned copy.

Each Chatbox composes its own header, not one independently swapped by workspace.
Source queries and relative motion remain focused capabilities called by Chatbox.
There is no kernel installation, abstract scroller owner or replacement controller
facade. Extract algorithms and geometry helpers as needed without duplicating the
Entry list, subscriptions, change dicts or scheduling ownership.

## Migration TODOs

1. Move activation registration ownership from `WorkspacePool` into Chatbox host.
   Replace pool-owned registration adapters rather than retaining two owners.
2. Replace template-driven pool host creation with Angular component ref management.
   Preserve current composer and transition visuals. Move sibling z-index,
   visibility and inert projection into the host; remove frontSlotId/pane-fg as
   parallel activation authorities. Keep outer workspace exit motion separate.
3. Implement distinct conversation/search/forward Chatboxes and their real typed
   inputs. Keep common lifetime commands small; no generic Chatbox bind/configuration
   protocol. Only conversation Chatboxes support cross-content pool reuse.
4. Implement source ownership, independent checks, three-node traversal and
   synchronous render/position execution directly in conversation Chatbox. Reuse
   focused capabilities without recreating a kernel or generic controller shell.
5. Compose the conversation header/provider in its Chatbox. Subscribe directly to
   outbox count facts; consumers own display state. Store spinner/3dot changes by
   separate admission keys, then consume them in the shared all-Entry transform.
6. Implement forward/search Chatboxes using their real data semantics. Preserve
   forward authorization, snapshot navigation and independent gallery lifetime.
7. Connect open/navigation intents and composer active-owner changes. Preserve
   request cancellation, draft safety, mounted-target navigation and no-op activation.
8. Guard asynchronous callbacks by binding/navigation identity after rebind. Remove
   old panel readiness and tab-state mirrors rather than adding generation fields
   to them. Tab activation never waits for content loading or animation.
9. Complete raw Entry/component/source contracts and implementation before migrating
   tests/playground and running full validation. Do not restore deleted compatibility
   DTOs or old renderer machinery merely to make intermediate builds pass.

## Chatbox-owned dialog stack

Chatbox owns its ordered internal dialog stack and mounts dialog components in its
own view container. This stack is not navigation: opening, reordering or closing an
internal dialog does not change routes, tabs or the global paneStack. The target
openDlg API returns the actual ref directly, without scopeThreadId owner lookup or
routing through global popup navigation. Global navigation retains its independent
page-removal semantics; internal ref.close closes only that window. New dialogs append at the top; only the top receives interaction,
focus and Back. Lower dialogs retain their state. An open operation returns an
owner-bound ref retained by Chatbox, with result/closed callbacks and explicit reuse
commands. Closing a ref closes that window; closing a range must be a distinct
operation, not an implicit side effect. Existing controller close semantics still
need migration. Appending files to an existing paste dialog does not implicitly
reorder the stack; explicit bring-to-front is separate.

Each dialog child injector provides its own `DialogRef` class via `useValue`.
Components use `inject(DialogRef)`; no string token or root singleton. Injection
provides control, while the Chatbox view container determines DOM ownership.
Window ownership is by Chatbox instance, not threadId lookup. Pass the binding's
captured AbortSignal to internal dialogs, not the entire binding. Each dialog owns
its async operations: binding abort or dialog closure invalidates work, whichever
occurs first. Unsupported cancellation still requires rejecting late results.
Rebind aborts the old binding, clears its dialogs without business-result callbacks,
then creates and initializes the new binding. Destruction ends owned dialogs too.
Never read a newer Chatbox binding to validate an older dialog's asynchronous result.

Native Back routes through Workspace to its active Chatbox, found in its pool by
stable info-signal reference identity. Chatbox gives the top dialog first refusal,
then handles its own states such as selection. A consumed Back never falls through;
otherwise Workspace handles its own return/hide action. No background Chatbox is
called when no active reference matches.

Chatbox requests composer avoidance whenever its stack is nonempty and releases
only its own request when empty. Workspace target visibility remains independent.
File paste is a file-only dialog owning its list and unsubmitted resource cleanup;
pure text remains in composer. Initial data is consumed once, later files arrive
through the retained ref. Cover cancellation before mount and explicit send-resource
handoff; never keep a second paste list in Chatbox or Workspace. Dialog/ref command
routing and this ownership migration remain unfinished.

## Independent composer rebuild

The Web composer is positioned absolutely relative to Workspace, not individual
Chatbox coordinates. CSS owns its horizontal alignment and background layout;
native hosts retain their whole native composer surface. There is no cube flip, outgoing face or DOM parking. Existing
hide behavior remains necessary; removing cube animation must not remove hiding.
Composer is layered above Chatbox within workspace, not at an app-global top layer.
Preserve existing external keyboard, resize and avoidance event hookups; only their
internal payload/consumption contract changes. Chatbox-issued avoidance and the
global avoidance subscription are independent sources: either can keep the whole composer hidden,
and releasing one must not release the other. Keyboard height changes directly
submit signed bottom-padding deltas to the independent padding list. Do not detect
viewport shrinkage, add alternate platform branches or a keyboard-specific scroller.

Composer remains a whole platform presentation surface so input and controls move
together with the keyboard. Do not split native input from Web recording/upload
controls. Keep existing behavior contracts, recording/file APIs and external event
hookups unchanged; their redesign is deferred. This supersedes the input-only-native
and unified-media-API proposal. Preserve permission handling, cancellation, picker
binding checks and staged-file cleanup. Native runtime ownership remains in Rust.

Keep current composer attachment and platform behavior contracts until their
redesign is decided; do not introduce a new universal bind API as part of cleanup.
Height changes target only the current bound Chatbox through the new padding
consumption contract. Old callbacks and dismiss commands must not affect a newer
owner. Preserve initial height and resource-safety behavior during later migration.

- Composer visibility follows Workspace's target state immediately on Web and native
  hosts: hidden hides now; shown reveals now if the active content and independent
  dialog/avoidance rules permit it. Never wait for animation completion or gate on
  animating/progress. Interrupted motion uses the new target immediately.
- Workspace hiding freezes outgoing composer/paste presentation; it does not itself
  dismiss the session, clear content or release staged resources. A Chatbox without
  composer capability cannot display a composer. Composer does not drive Chatbox
  lifecycle, and visibility must not be used as a substitute for focus/session facts.
- New-chat takeover owns normal cleanup of the previous composer content/resources.
  Chatbox unbind/destruction does not cancel the retained paste queue. On final
  Workspace destruction, stop all owners and invalidate pending callbacks first;
  release remaining resources LAST as an idempotent fallback. Cleanup must never
  affect resources already transferred to a newer context. Preserve the blur/save
  exit independently of visibility and resource cleanup.
- Workspace owns disabling during switches; disabled visuals are gray. Disabled
  state never prevents binding updates and repeated activation does not rebind.
- Avoidance affects the entire composer, not only its input. Resize uses avoidance:
  hide the real composer and retain its placeholder/reserve and session. Placeholder
  is presentation only, not another editor/context.
- Chatbox-internal dialogs request whole-composer avoidance, including its normal
  placeholder/reserve. Chatbox observes stack nonemptiness and notifies composer;
  dialog components never control it directly. Only the last closure releases this
  owner's request, without clearing resize/global avoidance or Workspace hiding.
- Resize restores eligibility after 200ms stability, but cannot clear another
  avoidance source or dialog hiding. No composer cube animation state is preserved.
- Entry/exit positioning is immediate, without a second composer slide animation.
  Native bounds publication, if needed, occurs at entry rather than continuous
  tracking. Exit uses the captured current position.
- Preserve layout height during avoidance; hiding must not report zero height.
  Actual dismissal removes the reserve. Height changes submit a dedicated change to
  Chatbox, including while loading or scrolling. Each activation submits the
  current dependencies before retrying checks, without waiting for layout. The
  composer reports its absolute integer height (including safe area, excluding
  IME) asynchronously even if unchanged. A padding-eligible check consumes the
  latest report by identity, applying its delta to internal bottom padding and
  its absolute value to the local placeholder. A later report survives consumption.
  Empty message mounts have no
  composer spacer; nonempty mounts render one trailing integer-pixel spacer in
  the normal render transaction, outside the message Entry transform.

Remove observer-driven bounds tracking, mutation searches for composers moved out
of their Angular containers, frame-by-frame native positioning and freeze/flush
recovery. Preserve integer-pixel composer/safe-area bottom reserve through explicit
CSS/layout ownership; removing live publishers must not silently remove that space.
The old geometry service's 720px breakpoint and 74px/82px defaults were fallbacks,
not authoritative values for the new independent component.

Cleanup has removed ComposerGeometryService, ComposerWidthSourceDirective and
NativeComposerBoundsController plus their production hookups. Replacement entry
positioning now uses the fixed top-edge transaction described below; complete
bottom-reserve ownership and relative motion remain unfinished. Existing cube DOM
parking, native events/drafts and shared layout freeze users require separate
migration; do not delete their valid behaviors as incidental cleanup.

### Shared composer event contract

Each Workspace hosts one Composer. A command is authorized by comparing the
caller's `info` signal reference with `ChatboxActivationService.active()`; there
is no separate ownership registration. Deactivation disables interaction before
releasing activation. A non-editing host requests hiding after activation.
Workspace visibility is independent of both commands and follows its target.

Each application replaces the UUID, signal reference, binding and callback as
one receiver. Web, Android and future adapters publish the same asynchronous
`geometry` fact with that UUID on application and subsequent size changes.
There is no initial response to await. Observe once per mounted surface; reject
stale UUIDs, inactive signal references and aborted bindings before dispatch.
Switching communication UUIDs does not restore over the same editor's draft.
Send snapshots are handed off immediately; the composer does not await admission.

## Relative scroll player and pending changes

The single scroll player's motion state is signed velocity and signed remaining
travel. Velocity direction and destination direction may differ during reversal
braking. RAF identity, timestamp and cancellation generation remain execution
bookkeeping. An explicit motion-kind flag distinguishes target travel from
overscroll recovery; it does not introduce a second player. Do not retain an
absolute destination or a mirrored target coordinate.

Before integrating each overscroll-recovery frame, check current geometry. If the
previous frame needed recovery but the current frame no longer does, stop
immediately: apply no stale velocity or remaining displacement, leave the current
DOM position unchanged, and invalidate the pending recovery frame. This is not
successful completion of a target-navigation request. Ordinary target travel must
not stop merely because overscroll is zero. Recovery stopping still permits the
host's normal motion-settled check for pending changes.

Each frame computes an animation displacement, applies it to the current
scrollTop/overscroll mapping and subtracts that displacement from remaining travel.
Trim, anchor compensation and composer reserve changes adjust only scrollTop and
overscroll; they do not change velocity, remaining travel or the clock. Remove the
legacy `targetOffset`/`rebase` contract when implementing the player. Preserve
acceleration, braking, boundary safety, reduced-motion policy and stale/reentrant
callback protection. Genuine boundary arrival and skipped invisible travel require
explicit progress handling, unlike geometry compensation.

The absolute-target implementation is replaced by `ChatboxRelativePlayer`. The
component supplies live geometry and relative position mapping, mounted-message
travel, boundary recovery and deactivation finishing. Focused executable tests cover
the player and component transactions; full workspace lifecycle migration is separate.
The replacement must validate finite geometry and guard both geometry reads and
position writes against reentrant cancellation or replacement. Invalid geometry
cancels the operation. Reduced-motion positioning settles the same operation only
after applying position; never publish success for a superseded operation.

Expose three producer methods: `enqueueChange`, `requestPadding` and
`markTrimNeeded`. Keep admission checks and timer scheduling internal to the render
owner; callers do not pair these methods with separate throttle/check calls.
`enqueueChange` stores payloads without immediate execution. Loader changes mean
older/newer spinner results, not ActivityEntry; only scroll-specific checks consume
them. Highlight requests from successful scroll/reload callbacks immediately request
a check, including during motion. Other changes share the 100ms coalescing check. Stop and
activation retry deferred ordinary work without bypassing that throttle.

Every change category uses the same current/next consumption model. Current is the
applied state; enqueue stores next. Each admitted check enters transform at most once;
transform selects eligible next records and derives the result from current plus them. Only after successful
application does current advance and the consumed next become empty. Preserve
unselected/failed work and records arriving during application; clear captured
versions or list prefixes, never the whole store. No next means unchanged, not a
reset. Maps, ordered queues and latest-value slots retain their distinct storage
semantics without introducing separate consumption protocols. Initial construction
seeds current explicitly. Current is the Entry/presentation data bound to components;
transform reads those existing values and admitted next, then a single commit updates
the bindings. Do not copy that presentation into a host or TransformContext current
container. Display-level unread/history evidence and inputs for initial/new Entries
remain necessary and must have explicit ownership, not DOM-derived fallbacks.
Change sources register their respective next dicts with the transform owner;
there is no unified next parameter object. Traversal consults only records admitted
for this round. Capture record identities/versions to preserve arrivals during
application without copying all changes into another aggregate. Registered processors
must not initiate independent scans or renders. Registration remains to be implemented
with producers and consumers; never preapply changes into component-bound data.
The speculative `splitRenderId` and its context wrapper are removed. Compute each
round's trim boundaries and positioning anchor separately; do not assume either
implies a left/right traversal split.

Chatbox forwards own-avatar preference changes into a latest-value pending variable
through `enqueueChange`. Capture and consume its version with ordinary changes in
one transform/render, preserving newer arrivals. Seed the initial preference during
construction. Components render transform results rather than independently observing
this preference; never close or recreate Workspace to apply it.

Before transforming, select an Entry and capture its **top edge** relative to the
viewport, including residual overscroll. Selection ends at that capture. The fixed
coordinate is immutable for the transaction: no bottom-edge switch, surviving-UUID
lookup, aliases, neighbour fallback or replacement identity remapping is permitted.
Carry the source-order split through traversal independently of trim boundaries.
Entirely-left output stacks before the baseline; right output starts there. Empty
removal is a zero-height split, including when all Entries disappear. Replacement
and split output begins at the baseline; a merged row spanning the split begins at
that same baseline. Generated leading separators and edge spinners precede it.
After rendering, measure the left extent and subtract the captured coordinate to
obtain the desired scroll coordinate. Clamp only the native scrollTop; represent
the remaining signed displacement by content translation (overscroll). Neither
clamping nor truncation changes the captured baseline or selects a new anchor.
Keep ordinary changes separate from the auxiliary map. Top spinner, bottom spinner
and ActivityEntry changes share one map with distinct admission keys and Entry UUID
matching; spinner direction selects the corresponding key. New-message seq/author facts use an ordered array, while
padding uses an independent ordered list of signed top/bottom pixel deltas. Do not
combine all groups into a single queue or expose an allowScroll flag: admission
follows change type/state. Ordinary changes wait during scroll animation;
eligible edge and composer geometry changes can be consumed without restarting it.
Top/bottom scroll events check the auxiliary map for the corresponding spinner
change. The dedicated directional transform consumes only that key, not ActivityEntry
or the other spinner. Before transforming, compute the opposite-side trim boundary
from mounted DOM without mutating Entries or DOM. Apply the retained range, repair
the opposite edge spinner and apply the selected change in one transform and one render.

`enqueueChange` immediately checks highlight requests through common admission;
inactive requests remain pending. Highlight animations track actual finish/cancel
events. While any remains active, item and boundary transforms wait; padding and
additional highlight requests remain eligible. Binding abort cancels animations.
Spinner arrivals update the auxiliary map and immediately run the scroll handler's
matching edge check, even after scrollend or when content does not fill the viewport.
This does not start scrolling or schedule the ordinary delayed check.
Only scroll's special directional check triggers the spinner transform, independently
of padding/trim timers. The ordinary change check does not consume spinner changes.

Entry height-changing operations call `markTrimNeeded()`, including gap updates,
revoke, merge and ActivityEntry changes. Padding, composer/keyboard/top-bar changes
and viewport resize are excluded. `markTrimNeeded` internally marks pending
inspection and coalesces its own 100ms trim check, not a resetting debounce; callers
never invoke a separate scheduling method. `requestPadding` synchronously accumulates
and validates pending padding, then internally coalesces its own 100ms padding check.
Neither method immediately changes the DOM.

Change, padding and trim own separate checks, pending state and timer/microtask
handles. Do not merge them into a total dirty flag or scheduler. Share the padding
transform and render-transaction guard, not scheduling ownership. Same-frame sequential
checks are valid; no forced frame separation is required. Checks validate only common
admission (active binding, render readiness and reentry), entering transform at most
once. Inactive checks are ignored without consuming or discarding pending work.
Transform selects eligible categories using current scrolling state. Empty transforms return;
blocked checks retain work for an eligible lifecycle event rather than polling.
Abort cancels every scheduling handle, and queued callbacks validate binding lifetime.
No content transaction starts before the preceding render and positioning complete. Ordinary two-sided trim waits while scrolling; retain the request
and check again on stability. Never append an immediate second trim/render from the
mount-completion callback or calculate new boundaries from stale geometry.
All checks enter the same transform; padding is selected and applied inside it,
never consumed separately before or after it. During motion padding remains eligible
while ordinary Entry changes remain pending; directional spinner admission is retained.
Apply combined padding and Entries in one positioning transaction: the measured
split baseline already includes padding displacement, so do not compensate twice. Clear only
the captured padding prefix after success. A later scheduled check must not replay it
or discard unrelated pending trim/change work. Preserve newly arriving deltas.
A padding-only transform updates the divs and positioning without scanning, rebuilding
or rendering Entries or trimming. Preserve pending padding during loading. Activation
requests fresh checks for all pending categories, including padding and auxiliary-only
work; ordinary pending is not a total admission gate.
Producers reveal overlays first and then report height differences, not absolute
latest heights or source-specific slots.

The outer content adds only top/bottom avoidance padding around inner content.
Inner content contains all Entries, including spinner and 3dot. Every Entry has a
UUID (`renderId`) and may anchor positioning; never replace an auxiliary anchor
with a real-message anchor. Data updates retain UUIDs; replacement creates new ones.
Spinner/3dot changes are stored separately by admission key, but consumed by the
same transform, including 3dot seq/author and avatar decisions. After successful rendering and positioning,
remove every captured eligible record, including unmatched UUIDs. Item unmounting
never clears its associated pending change, and matching/traversal never deletes
records. Structural maps consumed together belong to the same captured batch and
share one success-only cleanup point. Preserve the batch on failure, and preserve
deferred keys and newer same-key reentrant records on success. Tail spinner and 3dot are mutually exclusive,
with both absent also valid; the top spinner is independent and spinners occur
only at window edges. While a bottom spinner is mounted, PendingChanges retains
latest notifications and outbox changes. A spinner owns only paging data. The
final page admits the deferred facts against the new boundary. When trim or a
partial catch-up replaces Activity with a spinner, return its outstanding facts
before newer queued notifications; never carry an old request into the new row.

Applied Entries have a mandatory groupId. Transform assigns stable sender groups;
structural rows use their own identity. The flat list remains authoritative for
anchor partitioning, including date and unread rows. The computed layout adds day
and sender containers for native CSS sticky positioning. Activity renders outside
both, with independent self/peer continuation spacing and non-sticky avatars.
DOM positioning queries the rendered identity rather than a direct child index.

Trim measures inner all-Entry content, not outer padding. For each direction, use
the actual Chatbox viewport height H: trigger beyond 3H and retain complete Entries
through the first boundary reaching or exceeding 2H. Keep the boundary-crossing
Entry rather than forcing a strict 2H maximum. In the same traversal repair the
first/last Entry's padding, spinner and avatar context. Item layout counts upper
padding; only the final item counts bottom padding. Record whether repositioning
is needed according to change and element types; do not reposition unconditionally
or add a second full-list geometry comparison.

Subscribe to conversation latest-seq notifications before initializing the source.
Chatbox owns the processed boundary and an arrival-ordered buffer of every
received seq plus its exact author identity, and exposes the needed state to 3dot.
Do not collapse that buffer to a maximum seq or invent messages skipped by head
notifications. Each notification submits a change. Consume pending latest
facts during the transform's final 3dot decision, using boundary evidence produced
by that same traversal; do not add pre/post full-list scans. Consumption clears the
pending notification data, not the continuous binding-scoped subscription. Outbox
presentation remains independent of history catch-up completion.

Workspace publishes body bounds on mount, resize and completion of presentation motion. Resizing independently avoids the composer until 100 ms after the last size change. Web uses DOM layout; native consumes the settled bounds. Both use the same visibility and avoidance contract.

The active chat is pinned when at the applied bottom. Keyboard, emoji and composer heights contribute to one bottom reserve. Apply its signed change once after anchor positioning, keeping history messages at the same distance from the composer edge within scroll limits. Explicit navigation owns its target. Live arrivals use the same follow budget on all platforms; command transport is independent of positioning.

### Go to bottom

Latest navigation first checks unconsumed seq notifications: any pending seqs
require a direct latest-window reload. Only when none remain does it inspect applied
latest-end coverage: scroll if mounted, otherwise reload. Entry type alone is not
coverage evidence. Any Entry UUID, including spinner or ActivityEntry, can anchor
the single scroll player. Reload consumes only covered facts; preserve notifications
arriving during the request and reject stale binding/navigation results.
Otherwise Chatbox queries the latest window using its existing source, then
builds/positions the result. UI bottom state combines actual bottom geometry with
applied noNewer evidence; follow-bottom policy is separate. Do not recreate source or
binding to go to bottom. Query publication still checks binding and request identity.

### Direct Chatbox execution

`ChatBoxScroller`, `ScrollerResource`, their installation options and abstract
application APIs have been removed. Entry types remain in
[`chatbox-entry.contract.ts`](../../web/src/app/lib/chat-box/chatbox-entry.contract.ts);
raw window results belong to the source contract. There is no `RenderCommit`
transport between separate layout owners: Chatbox retains per-round geometry,
traverses, renders and positions directly. Structural transactions now position a
fixed top-edge split using legal scrollTop and residual content translation. Relative velocity/travel integration and recovery are implemented; broader typed-host
and navigation lifecycle migration remains incomplete.

Change, padding and trim retain independent schedules. Their checks own common
admission and consult shared transaction state for render readiness and reentry safety;
transform owns category eligibility based on current scroll state. Do not restore
a total boolean gate, second pending store or duplicate activity reducer.
Requested ordinary trim checks both ends after scrolling stabilizes.
The boundary transform is special: its spinner-only directional path precomputes
an opposite-side truncation boundary and applies it with its content update in one
render. It still observes scroll eligibility, not a universal bypass: only the
geometrically eligible direction is captured, ordinary changes remain deferred,
and ActivityEntry is not part of that path. Other checks use the normal transform,
which selects eligible work internally.

## Clean conversation service migration

A new ConversationService is introduced independently of ConversationListService;
it neither extends nor wraps the legacy facade. Initially it exposes repository
facts, cache paint, a per-thread current-state selector and existing outbox-derived
presentation. It is not yet wired to production consumers. Current-state selectors
are not substitutes for per-notification delivery.

Keep legacy consumers working through their existing facade until individually
migrated. Do not copy old navigation, active selection, unread display caches or
reconnection methods into the new service. Audit the repository notification
contract before adding binding-scoped observation: seed without a subscription gap,
preserve exact seq/author associations, and distinguish initialization absence from
explicit removal. Add read reporting and business commands only with verified
semantics and consumer migration. Remove the old facade after production consumers
are migrated; it is not intended as a permanent compatibility layer.

## Conversation subscription and blocked state

Seed the Chatbox from an initial conversation snapshot, then consume binding-owned
conversation updates, including blocked state, teardown facts and latest-message
notifications. Establish observation before source initialization so loading cannot
lose notifications. Each latest seq must be paired with the author of that exact
seq, never an independent preview sender. Preserve every received seq/author pair.

Blocked is a high-priority special state, not merely a generic send permission.
Preserve the existing blocked visual presentation and show composer disabled;
context attachment and global active identity still update. Replace the legacy
blocked/unblocked reload-by-unbind/bind branch with subscription-driven handling
when implementing this flow. Do not change history-access semantics incidentally.

Conversation-driven teardown is delivered through the subscription and uses the
same idempotent host unbind/preDestroy operation as explicit workspace teardown.
Do not add a second cancellation authority. Binding abort ends the subscription;
late events from an old subscription cannot affect a rebound Chatbox.

## Unread display state

The Chatbox render controller owns one applied `unreadSeq: number | null`, specified
by ChatboxDisplayState. The binding captures the last read sequence (zero is
valid; a missing cursor warns and defaults to zero). Only a real message or album
strictly beyond that boundary can introduce a divider; never append a trailing
divider. When both labels apply, emit the unread divider first, then the date
immediately before its message or album. Preserve this order during trim. Pending unread changes are separate unconsumed commands, not a
second applied position: undefined means no update, while a change with seq null
removes the divider. On admission, update the applied position and pass it through
TransformContext.unreadSeq on every traversal. Transform computes divider placement
from that value; neither kernel nor provider stores another display-position copy.
Do not restore unreadDividerReady, applyUnreadDivider or a cached divider Entry.
Conversation supplies initial/read facts; live read progress does not implicitly
move this display position. Explicit unread changes can replace it on reopening.

## Component-owned transform and consumption

Transform is a stateful method of the owning component, not an injected pure function.
It reads registered change dicts and component variables directly. Existing Entries
are ordinary bound data, not a current wrapper; pending changes are not aggregated
into a generic next parameter object. Keep the immutable captured top-edge baseline,
consumed-record identities and height-change flags in the owning transaction.
The complete traversal produces an Entry list; an empty list is simply empty, not
an empty/positioned result union. Publish once after traversal, never render from
individual three-node steps. Component access does not permit in-place mutation of
bound presentation before commit or consumption of unadmitted change categories.

Update the middle item using previous/current/next, with nullable neighbours at
both edges. Preserve one processed predecessor and one-item lookahead during the
single forward traversal. Do not add a preprocessing expansion or a second list
scan. This supersedes the earlier two-item-only updater description.

The component traversal now retains whole albums. It recursively splits only at
an internal capacity, unread, date or incompatible-member boundary; adjacent merges
take a whole compatible row or the prefix that fits, leaving the suffix as lookahead.
There is no per-message atom expansion/reassembly pass. Unchanged rows retain their
objects, member arrays and render UUIDs when selection and presentation inputs match.
Each split piece inherits its source side of the captured baseline; a merge spanning
that split starts at the baseline without remapping an anchor identity. Structural
change matching remains on the source cursor, so recursive pieces do not replay a
captured replacement. Success-only captured-batch cleanup is unchanged.

Focused method-extraction tests execute the component traversal and render/position
transaction with synthetic geometry, including local split/merge propagation and
identity retention. They do not mount Angular or verify browser layout.

Each spinner has a fixed request direction. Its change carries the captured
adjacent end/start boundary, UUID and complete result. Compare with current
neighbours; stale responses must not assume their original neighbours remain
mounted. Source page items/hasMore suffice; do not add take/through coverage
metadata. Spinner requests continuously extend the mounted edge in their fixed
direction and do not create joining gaps. After replacement, hasMore creates the
next same-direction spinner to continue loading; false ends that edge's loader.

3dot catch-up is different: its still-unfilled joining interval is returned as
ServerGap, the same type already present in MessageInput for explicit server gaps.
Do not apply that catch-up gap rule to spinner continuation. Explicit server gaps
in raw results retain their own meaning. During the change traversal, merge only
touching gaps with the same state; never bridge a known message or merge a gap with
a spinner. Mounted gaps request their own intervals, and subsequent complete
payloads replace them. Empty pages do not independently prove terminal history; hasMore supplies
that directional evidence.

At render admission, choose eligible pending groups based on motion state. After
successful application, delete only consumed records and their corresponding
markers. Preserve newer same-UUID changes arriving during rendering; do not clear
entire maps. Consume only the processed notification-array prefix. Composer height
also needs consumption identity so a later update is not cleared accidentally.
Remaining deferred work retains its category's pending state and waits for the next
eligible check; do not restore a single total dirty flag or a polling loop.

## Draft and link-card context restoration

Active-owner changes and closing save the previous composer draft before replacing
or releasing its editor/native context. Initialization prepares the conversation
context; attach uses the latest draft, not a permanently frozen initialization
snapshot. Repeated activation must not restore over current edits or cursor state.
Reuse existing draft storage, send-admission/version protection and native draft
adapters; remove redundant cube/host caches only after their consumers migrate.

Context carries link URL, generationId, expiry and trigger information. Existing
LinkCardGenerationService remains the single result/status store. Attach restores
an existing valid result, resumes pending observation, or queries missing state by
ID. Do not overwrite succeeded/failed cache with synthetic pending state, retry a
failed task on every attach, or unconditionally generate on context assignment.
Expiry/input-change handling follows existing domain rules; backend expiry behavior
has not been audited here. Preserve in-flight start identity across view switches
so a missing response ID does not cause duplicate generation submission.

The concrete host change input is recorded in
[`chatbox-change.contract.ts`](../../web/src/app/components/message-thread/chatbox-change.contract.ts).
The unused send-activity forwarding helper has been removed. Producers enqueue
facts directly through that interface; runtime producer wiring and the host's
stateful traversal still require implementation.

## Binding identity and callback safety

A mounted host identity and a binding identity are different. The same host can
enter preDestroy and bind again. Every source result, ready notification, header
action and binding-owned state callback must capture the binding that created it.
Before publishing, verify that it is still current and its signal is not aborted.
Checking only panel identity, content identity or threadId is insufficient.

Binding abort is synchronous. Cleanup must release only resources belonging to
that binding; an old callback must never clear a new Chatbox, activation registration
or composer context. Navigation requests additionally need request identity within
the current binding. Do not solve this by resetting the global outbox or recreating
the host on every open.

## Concrete migration entry points

- `WorkspacePool`: replace panel-owned registrations and wrapper-phase activation
  gating with calls to host refs; make callbacks binding-aware.
- `ChatPaneComponent`: replace thread-keyed template host allocation; move sibling
  layering into hosts while retaining workspace outer motion.
- `ChatboxComponent`: extract viewport/content, source/kernel and synchronous
  rendering as one conversation-Chatbox boundary, not separate partial adapters.
- `ChatSurfaceLifecycle`: migrate the legacy thread-specific binding consumers
  together. Never make threadId optional or invent sentinel values for other Chatboxes.
- `ChatInputComponent`: consume conversation composer capabilities and active owner;
  do not use enabled state to bind/unbind or duplicate global active state.

## Current limitations

The pool currently still owns registrations, uses template-created hosts and
contains legacy phase/visibility activation logic. Chatbox is still conversation-
specific, and composer still consumes that legacy binding contract. The new host
interfaces are not implemented. These paths must be migrated, not treated as the
completed architecture.

### No initial anchor

A captured anchor remains valid even when its Entry is removed. With no initial
capture, newly rendered content starts at the viewport bottom edge (the first
Entry top meets the viewport bottom), represented by legal scrollTop plus residual
translation. Reload supplies its explicit destination to the relative player. First
initialization instead positions its specified target centrally before presentation,
applying the entire visual coordinate without first clearing overscroll. Ordinary
no-anchor insertion has no navigation target: boundary recovery only legalizes its
bottom-edge starting coordinate; it does not invent a target-message completion.
