# Chatbox host and scene architecture

## Status

This is the agreed target architecture and migration checklist, not a description
of a functioning implementation. The production Entry/source/kernel chain remains
incomplete. Existing tests and playground consumers have not been migrated.

## Ownership

| Owner | Responsibilities |
| --- | --- |
| Workspace pool | Compose navigation, consume scene open intents, find instances by content identity, create Angular component refs, activate and position targets, arrange layers and animations, destroy refs on explicit removal |
| Chatbox host | Fixed content identity, stable global activation registration, active-driven z-index/visibility/inert state, binding cancellation authority, scene mounting |
| Scene Angular component | Compose header, source and kernel; own synchronous rendering and local content positioning; emit open intents to workspace |
| Source | Raw data queries and network orchestration, consumer cancellation |
| Kernel | One Entry list, incremental transform, DOM anchors, geometry and one scroll player |
| Header | Scene-specific information/actions and binding-scoped consumers |
| Composer | Workspace-relative presentation, platform-neutral binding/input/height contract, disabling and avoidance; no cube flip |
| Global outbox | Durable sends across all threads, independent of host lifetime |

Single chat, group chat, forward and search are the four scene variants. Direct
and group chat can share ordinary-conversation implementation. Different content
uses a different host; a host is not retargeted to another conversation or scene.
Forward and search must not use fake thread IDs or claim ordinary history coverage.

The pool uses component refs to manage hosts. Inside a scene, Angular `@for`
continues to render Entries keyed by `renderId`. There is no manual message DOM
renderer, second display list or kernel height model.

## Public commands

The initial contract is in
[`chatbox-host.contract.ts`](../../web/src/app/components/message-thread/chatbox-host.contract.ts).

- `bind()`: create a fresh binding for the host's fixed content. If already bound,
  do not implicitly reset or navigate.
- `unbind()`: abort binding-owned work and retain mounted presentation. This is
  `preDestroy`, not a pending request for actual destruction.
- `activate()`: claim global active ownership. Repeated activation is idempotent.
- `destroy()`: terminal resource cleanup; workspace destroys the Angular component
  ref. Normal Angular destruction must also perform terminal cleanup.

Binding contracts have no universal `threadId`. Ordinary-chat scene configuration
owns its conversation identity. Source, kernel and header consumers share one
binding abort signal. A later bind creates fresh capabilities, never revives an
aborted source/kernel, and establishes its own initial state.

## Activation

The global activation service stores a stable registration reference. Each host's
read-only active signal compares that reference by identity. No second writable
foreground state belongs in lifecycle, pool or kernel.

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
suppress binding changes. Non-composing scenes have no send capability.

## Pool and exit behavior

- Reopen existing bound content: activate and deliver a scene navigation intent.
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
positioning target. Scenes do not select hosts, manipulate navigation stacks or
compose cross-scene navigation. Forward nested-open and search result-open actions
emit intents to workspace.

Local positioning is separate from binding. Reopening the active host must not
reset its mounted window or recreate the composer session.

For an unread target already mounted, update the unread boundary and pending
navigation, mark dirty, and let the active scene run the normal render transaction.
After rendering, use the existing scroll player to place the unread anchor at 50%
of viewport height, clamped to scroll bounds. For an unmounted target, source
queries a new window and the scene builds it; do not recreate the whole host.
Validate binding lifetime and navigation generation before publishing query results.

The scene owns synchronous `build/applyChanges -> detectChanges -> rendered` with
reentry protection. Navigation does not add a completion Promise, deferred reanchor
timer or independent scheduler. Initial unread boundary remains separate from live
read progress. Read reporting measures now and submits through conversation once.

## Scene composition and extraction boundaries

The component boundary is specified in
[`chatbox-scene.contract.ts`](../../web/src/app/components/message-thread/chatbox-scene.contract.ts).
A scene implements binding and local positioning with its own configuration/target types;
the generic host does not interpret ordinary-chat, forward or search parameters.

A fresh host binding creates a fresh scene component. Unbinding aborts its work but
retains its Angular view for presentation. Rebinding replaces that view through
Angular and installs a new scene. Only the outer host element persists; individual
Entry children are never manually destroyed or rebound by the pool.

Extract responsibilities from the current monolithic Chatbox in these groups:

| Destination | Move together |
| --- | --- |
| Generic host | Public ref commands, registration, binding abort authority, retained scene view |
| Conversation scene | Viewport/content, source/kernel installation, Entry rendering, synchronous commit and local positioning |
| Conversation provider/header | Conversation metadata, permissions, unread/read capabilities, thread-derived send presentation |
| Conversation interaction capabilities | Selection Map, copy/forward actions, gallery intents and composer send dispatch |
| Forward scene | Existing authorized bundle fetch, access context and nested-open intents emitted to workspace |
| Search scene | Scope/query, sparse results and result-open intents emitted to workspace |

The previous Chatbox selection ownership rule follows the conversation presentation
into the scene, not the new generic outer shell. There is still exactly one Map;
this extraction must not introduce a host-to-scene selection mirror.

Header is composed by its scene, not independently swapped by workspace. Source
and kernel remain separate classes composed by the same Angular scene; combining
them into a component does not permit moving query orchestration into the kernel.

## Migration TODOs

1. Move activation registration ownership from `WorkspacePool` into Chatbox host.
   Replace pool-owned registration adapters rather than retaining two owners.
2. Replace template-driven pool host creation with Angular component ref management.
   Preserve current composer and transition visuals. Move sibling z-index,
   visibility and inert projection into the host; remove frontSlotId/pane-fg as
   parallel activation authorities. Keep outer workspace exit motion separate.
3. Implement generic host commands and binding lifetime without `threadId`.
   Keep ordinary-chat identity in its scene; migrate existing consumers together.
4. Extract the current conversation body into a scene component. Move source/kernel
   installation and synchronous render ownership there; remove host-wide
   `ScrollerResource` and stale kernel scheduling methods.
5. Compose conversation header and provider inside the scene. Expose global outbox
   presentation by thread without copying counts. Keep 3dot outside Entry transform,
   but include geometry changes in the same render transaction.
6. Add forward/search scene contracts using their real data semantics. Preserve
   forward authorization, snapshot navigation and independent gallery lifetime.
7. Connect open/navigation intents and composer active-owner changes. Preserve
   request cancellation, draft safety, mounted-target navigation and no-op activation.
8. Guard callbacks by binding identity after rebind. Current pool readiness and
   tab-state callbacks are panel-identity based and are not yet binding-safe.
9. Complete raw Entry/component/source contracts and implementation before migrating
   tests/playground and running full validation. Do not restore deleted compatibility
   DTOs or old renderer machinery merely to make intermediate builds pass.

## Independent composer rebuild

Composer is an independent Angular component positioned absolutely relative to
workspace, not individual Chatbox coordinates. CSS owns horizontal alignment and
background layout. There is no cube flip, outgoing face or DOM parking. Existing
hide behavior remains necessary; removing cube animation must not remove hiding.

The active conversation Chatbox calls one platform-neutral synchronous bind command,
receives the initial layout height and subscribes to binding-owned input. Browser
and Android use the same caller contract. Later height changes notify only the
current bound Chatbox. Old callbacks and dismiss commands cannot affect a newer
owner. Initial height must be synchronously available from the layout contract;
platform measurements may correct it later without delaying binding.

- Composer sessions follow active ownership. A scene without composer capability
  issues `dismiss()`; no real composer component remains. Workspace disappearance
  clears global active ownership and dismisses composer. Dismiss ends input/session
  work and removes the actual component and reserve, not merely its visibility.
  Composer does not drive Chatbox lifecycle.
- Workspace owns disabling during switches; disabled visuals are gray. Disabled
  state never prevents binding updates and repeated activation does not rebind.
- Avoidance is separate from disabling and dismissal. Resize or dialogs hide the
  real input surface and show a final-state placeholder above Chatbox content but
  below its dialog. Placeholder is presentation only, not another editor/context.
- Resize restores eligibility after 200ms stability, but cannot clear an unrelated
  dialog avoidance reason. No intermediate cube animation state is preserved.
- Entry/exit positioning is immediate, without a second composer slide animation.
  Native bounds publication, if needed, occurs at entry rather than continuous
  tracking. Exit uses the captured current position.
- Preserve layout height during avoidance; hiding must not report zero height.
  Actual dismissal removes the reserve. Height changes submit a dedicated change to
  Chatbox, including while loading or scrolling. Empty message mounts have no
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
positioning and bottom-reserve ownership are not implemented. Existing cube DOM
parking, native events/drafts and shared layout freeze users require separate
migration; do not delete their valid behaviors as incidental cleanup.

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

`OffsetScrollMotion` is still the legacy absolute-target implementation. Its TODO
marks the replacement boundary; no relative player is implemented yet.

Keep the name `requestChange`, but submit the payload in the same call. The host
merges pending state, marks dirty and invokes one `check()` admission entry point.
Activation, mount completion and animation opportunities invoke `check()` without
manufacturing a change. Remove the separate mutation-plus-empty-request protocol.
Maintain separate pending groups for ordinary changes, 3dot and spinners;
UUID-bearing changes use identity-keyed maps, with spinner direction available to
its update strategy. New-message seq/author facts use an ordered array, while
composer height is one latest-value variable. Do not combine all groups into a
single queue or expose an allowScroll flag: admission follows change type/state. Ordinary changes wait during scroll animation;
eligible edge and composer geometry changes can be consumed without restarting it.
Directional edge changes trim only the opposite side before applying their changes,
protecting visible content and the anchor. Composer reserve is not a message Entry;
render it only with mounted messages, using the latest height even when its change
arrived while initial loading was pending.

Subscribe to conversation latest-seq notifications before initializing the source.
Chatbox owns the processed boundary and an arrival-ordered buffer of every
received seq plus its exact author identity, and exposes the needed state to 3dot.
Do not collapse that buffer to a maximum seq or invent messages skipped by head
notifications. Each notification submits a change. Consume pending latest
facts during the transform's final 3dot decision, using boundary evidence produced
by that same traversal; do not add pre/post full-list scans. Consumption clears the
pending notification data, not the continuous binding-scoped subscription. Outbox
presentation remains independent of history catch-up completion.

### Go to bottom

If the real latest-end message is mounted, resolve its Entry and use the single
scroll player. A window's final Entry, spinner or gap alone does not prove that the
current latest end is mounted. Otherwise the scene queries the latest window using
its existing source, then builds/positions the result. Do not recreate source or
binding to go to bottom. Query publication still checks binding and request identity.

### Remaining legacy kernel application APIs

The kernel's no-argument applyChanges/canApplyChanges are still legacy scaffolding.
Its duplicate pending activity store, sendActivityChange and latest-seq notification
entry point have been removed; producers use the host change contract. Migrate them together with host check and
admitted transaction work; do not implement a second pending store or dirty flag
inside the kernel. Ordinary trim waits for admission, but eligible directional
spinner/3dot transactions may trim their opposite side during scroll motion.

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

Seed the scene from an initial conversation snapshot, then consume binding-owned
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
late events from an old subscription cannot affect a rebound scene.

## Unread display state

The scene render controller owns one applied `unreadSeq: number | null`, specified
by ChatboxDisplayState. This is a state contract only; the legacy Chatbox has not
instantiated it. Pending unread changes are separate unconsumed commands, not a
second applied position: undefined means no update, while a change with seq null
removes the divider. On admission, update the applied position and pass it through
TransformContext.unreadSeq on every traversal. Transform computes divider placement
from that value; neither kernel nor provider stores another display-position copy.
Do not restore unreadDividerReady, applyUnreadDivider or a cached divider Entry.
Conversation supplies initial/read facts; live read progress does not implicitly
move this display position. Explicit unread changes can replace it on reopening.

## Local transform context and consumption

Update the middle item using previous/current/next, with nullable neighbours at
both edges. Preserve one processed predecessor and one-item lookahead during the
single forward traversal. Do not add a preprocessing expansion or a second list
scan. This supersedes the earlier two-item-only updater description.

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
Remaining deferred work keeps dirty and waits for the next normal check opportunity.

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
The send-activity helper now targets that payload-bearing host interface; the
runtime host implementation and old kernel contract still require migration.

## Binding identity and callback safety

A mounted host identity and a binding identity are different. The same host can
enter preDestroy and bind again. Every source result, ready notification, header
action and binding-owned state callback must capture the binding that created it.
Before publishing, verify that it is still current and its signal is not aborted.
Checking only panel identity, content identity or threadId is insufficient.

Binding abort is synchronous. Cleanup must release only resources belonging to
that binding; an old callback must never clear a new scene, activation registration
or composer context. Navigation requests additionally need request identity within
the current binding. Do not solve this by resetting the global outbox or recreating
the host on every open.

## Concrete migration entry points

- `WorkspacePool`: replace panel-owned registrations and wrapper-phase activation
  gating with calls to host refs; make callbacks binding-aware.
- `ChatPaneComponent`: replace thread-keyed template host allocation; move sibling
  layering into hosts while retaining workspace outer motion.
- `ChatboxComponent`: extract viewport/content, source/kernel and synchronous
  rendering as one conversation-scene boundary, not separate partial adapters.
- `ChatSurfaceLifecycle`: migrate the legacy thread-specific binding consumers
  together. Never make threadId optional or invent sentinel values for other scenes.
- `ChatInputComponent`: consume conversation composer capabilities and active owner;
  do not use enabled state to bind/unbind or duplicate global active state.

## Current limitations

The pool currently still owns registrations, uses template-created hosts and
contains legacy phase/visibility activation logic. Chatbox is still conversation-
specific, and composer still consumes that legacy binding contract. The new host
interfaces are not implemented. These paths must be migrated, not treated as the
completed architecture.
