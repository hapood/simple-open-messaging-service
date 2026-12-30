# Workspace panels: historical migration checklist

> Archived design notes, not current implementation requirements. See the
> [current workspace rules](chatbox-host-architecture.md#status) before using
> older guidance about slots, kernels, composer ownership or loading.

## Earlier scroller decisions

- Chatbox is the reusable host. A thread binding creates a one-shot kernel and source; kernel initialization receives threadId and the binding AbortSignal. Neither instance can be rebound. Same-binding window navigation may query/build again without recreating them.
- Binding abort permanently stops kernel animation, timers, observation and pending work, and cancels source/component subscriptions. Published Entries may remain inert for the host's exit presentation; DOM removal is host-owned.
- Source output is PlainMsg containing only concrete ChatItemData. No generic payload parameter, synthetic gap id, outer display interval, album-member id array or optimistic-correlation fields. Source results carry history-boundary evidence separately.
- Retain the existing coordinated database/network request policy; do not restrict network requests to windows entirely covered by gaps.
- Transform merges adjacent server gaps only when their intervals touch and their states match. Never merge a spinner with a gap, even at the top or bottom of the window, and never convert a gap into a spinner.
- Child components emit pure-data replace/remove Changes with an explicit Entry uuid. A replacement is the complete latest payload, not a callback or component reference; a subsequent notification supersedes the pending payload for that uuid.
- The host owns the synchronous publication transaction: build/applyChanges, local detectChanges, then rendered(commit). No committed-list copy or afterRenderEffect commit. Transform retains the old viewport position separately from its newly resolved anchor uuid.
- The current kernel is an abstract contract with explicit implementation TODOs. Production hosts/source adapters are not yet migrated; compilation and runtime acceptance are intentionally incomplete.

- One kernel Entry signal drives one Angular `@for`, tracked by `renderId`. Row components own their DOM; no hidden renderer or per-row height model.
- Content generation walks older to newer. The next (newer) row modifies the current (older) row; when the newer row is consumed or replaced, continue with its replacement. Each step looks ahead by one row, not an expanding affected range.
- Content merging and presentation dependencies are distinct. Avatar, date and compact flags read the final adjacent content; a presentation change alone must not restart content merging.
- Initialization uses the same boundary rules as subsequent generation. A missing neighbour identifies a mounted-window edge, not proof that remote history has ended. Edge loaders also require remaining-history and viewport-demand conditions.
- The first message in a mounted window has a fallback date separator. A gap has no timestamp, so the next message restores date context.
- Initialization does not capture old DOM geometry. Build designates the first element of the latter half as an Entry with a uuid, falling back to the last element of the former half, or the empty flow when both halves are empty. After mount, read total extent, viewport height and the designated element's geometry.
- For an existing mount, capture the element covering the viewport midline before generation. During the single generation walk, elements start on the left; the designated uuid establishes the split and subsequent elements belong to the right.
- When no element covers the midline, top overscroll uses the first mounted element; bottom overscroll and insufficient steady content use the last. Spinners are eligible. All cases use relative compensation and the same scroll player, not fixed edge alignment or preserved overscroll distance.
- In the animation RAF, if the entire mount lies outside the viewport, advance directly until its nearest edge touches the viewport. Retain the running trip and evaluate overscroll against the updated geometry.
- Position restoration looks up the designated Entry id, not a replacement chosen by positional index. The split-aware generation and initialization flow remain pending implementation.
- The kernel reads workspace-provided active permission. Production integration and rewritten kernel tests remain incomplete; older passing test counts below do not validate the new Entry implementation.

## Status convention

Checked items have implementation evidence, not necessarily full acceptance coverage. Unchecked items remain work or require verification. Existing work in progress must be preserved. This document records the agreed scope; implementation must not silently narrow it.

## Ownership and identity

- Workspace owns navigation, selection, tab mode, bounded heterogeneous pool, outer motion, and active permission.
- Panels own domain behavior, internal dialogs, and lifecycle side effects. Chat, forward history, and advanced search share one lifecycle contract.
- Tabs retain restorable descriptors/state independently of cached component instances. Stable tab IDs are independent of ordering and pool slot identities.
- Chat is unique by thread ID. Forward history is unique by bundle ID; authorization/root context is a loading parameter, not a second identity. Advanced search always opens a new tab, even for identical conditions.
- Explicit activate-by-tab-ID never performs content matching. State updates neither activate nor reorder tabs. Panel callbacks are bound to their owner.
- Pool capacity is shared across panel kinds. Eviction preserves tab descriptors, not component closures.

## Workspace behavior

- Tab mode: conversation-list clicks open or reuse a tab. Non-tab mode: replace or reuse the single page.
- Opening forward history or advanced search automatically enables tab mode and preserves the source page.
- Back hides the workspace without changing tab mode. Hiding in tab mode retains instances in idle; hiding outside tab mode pre-destroys and then removes the page.
- Disabling tab mode closes other tabs, retains the selected page as the single page, and leaves the workspace shown.
- Closing the selected tab selects its right neighbor, falling back to the left. Closing the last tab hides the workspace while retaining the mode preference.
- Newly opened tabs and activated overflow tabs move to the left. Already visible tabs need not reorder on activation.
- Own-avatar preference changes are forwarded by Chatbox into pending change state
  and consumed by the ordinary 100ms change check with other non-loader updates.
  Transform owns the resulting presentation; do not close or recreate the workspace
  or add component-local preference subscriptions.

## Lifecycle and motion

- Wrapper states: hidden, opening, shown, closing. Opening and closing are interruptible and reverse from the current progress.
- New selections and opens are accepted during motion. Opening while closing cancels the old exit commitment; opening while entering does not restart from an endpoint.
- One selected tab; business active permission is separate, not a second target-page identity.
- Revoke active at entry/exit transition start. Grant active only when shown and the selected instance is ready. Initialization must not depend on active.
- Panel states include initializing, idle, active, preDestroy, destroyed. preDestroy is idempotent and cannot be reversed: reselecting such a panel creates a new instance.
- Cancellation and instance identity prevent stale work from affecting new instances. Do not add redundant UI epoch/generation fields. Preserve necessary cross-worker/native session protections.
- Active transitions must propagate through existing worker and Rust ownership paths without parallel policy owners.

## Composer and viewport

- A composer service owns exclusive binding and presentation. Chat lifecycle acquires/releases it; the workspace schedules panels rather than moving composer DOM itself.
- Rebinding without release is an error: refuse, diagnose, and show a throttled toast.
- Switching away releases ownership and freezes the outgoing composer as gray/disabled. A new chat binding flips to the new face; forward/search or workspace exit dismisses it.
- Use one viewport-change path for search UI, composer height, tab strip, and other viewport changes. Active panels correct immediately without scroll animation; idle panels only mark dirty and balance once upon activation.
- Remove chromeEpoch and chat-specific resize command workarounds, rather than merely renaming them.
- Every conversation-list click supplies fresh unread information, for both reuse and creation. Merge it with current geometry before balance/positioning. Explicit seq jumps take precedence over unread positioning.

## Dialogs and return handling

- AppBackDispatcher delegates to global DialogController.handleBack, then Workspace.handleBack, then top-level/platform fallback. Workspace delegates only to its selected ACTIVE panel instance: panel-local DialogController.handleBack, panel internal back, then workspace hide. Every layer returns boolean consumption; inactive stacks never handle return.
- Global and panel dialogs use the same controller/ref/host lifecycle protocol at different scopes and mount points. PanelDialogRegistry is external owner lookup only, never a back-dispatch active-stack search. Workspace and panel back bindings are instance-scoped and removed on destruction; stale unregister callbacks cannot remove replacement bindings.
- Right-side panels become dialogs with slide-from-right presentation. Remove the independent aside/right-panel state, layout reservation, route synchronization, and back branches. Group More and its descendants belong to the chat panel.
- Each dialog renders its own backdrop; the backdrop targets that dialog, not whichever dialog happens to be top later.
- Stack dispatches requestBack to its top dialog and stops. Dialogs explicitly close, ignore, or show an internal confirmation. No fallthrough when ignored.
- Internal confirmation is owned by the dialog, not either outer stack. Back dismisses the confirmation; another back asks again. Only explicit confirmation closes the parent.
- Required instance-scoped close and requestBack capabilities. No optional close capability, legacy fallback, or empty-local-stack fallback to global.
- Closing itself uses an exact owner-bound reference; stale closes are harmless.
- Dialog results are handled within their owning scope. Owner destruction drops callbacks instead of notifying destroyed components with an artificial undefined result.
- Distinguish back requests from explicit successful close/result delivery.

## Tab interaction and stable DOM

- Shared panel header supports downward tab-mode expansion; upward gesture disables tab mode. Provide mouse/keyboard access as well.
- Pull a tab downward with interruptible pointer-following motion; expose the Close label above as it moves into the chatbox. Release beyond the threshold commits closure; otherwise reverse. No post-close page-switch animation.
- Hover/focus close control and non-layout-affecting unread dot with accessible description.
- Prevent activation or close-button clicks after dragging; handle pointer cancellation and direction/gesture ownership.
- No right-edge displacement or extra scale transition choreography.
- Visible tabs use a stable tab ID in one loop. Reordering/activation must not restart running animations. Overflow may destroy the tab item DOM; returning from overflow may recreate it. Panel lifetime is independent.

## Search

- First upward search starts from the bottom visible seq, including partial visibility. First downward search starts from the top visible seq. Subsequent searches start from the previous search position, not the viewport. Reset cursor when query changes; account for multi-seq album rows.
- Advanced search is reusable UI but always a new tab instance. Default scope is the source conversation; allow multiple selected conversations or all accessible conversations, not a user directory.
- Scope is explicit selected thread IDs or all; an empty selection is not implicitly all.
- Wrapper/tab state stores query and filters for recreation after eviction. Runtime requests/results belong to the panel.
- Search messages/files, use CDK virtual scrolling, load additional pages near the end, cancel superseded queries, and expose loading/error/retry states.
- Results open/reuse chat through the common entry and jump to thread seq. Activate an existing visible tab or move an overflow/new tab to the left.

## Message data and demand ownership (corrected agreement)

- Fetch results belong to the panel's internal message collection, using the existing source, not to a viewport window. Same-panel window replacement must not discard data via a window-lifetime guard. preDestroy cancels/ignores results. Active results within the update region schedule balance; idle results only mark dirty.
- Except initialization, pagination and gap fetches are owned by mounted special-message subscriptions through a uniform message capability contract. Scroll, balance, and window code do not directly fetch. Mount subscribes once; moving a stable-key item preserves DOM, component state, and subscription. True unmount unsubscribes through the existing cancellation chain; orphan requests are not retained. Failure retries are manual; source deduplication remains the only deduplication layer.
- Top/bottom spinner items remain until the corresponding boundary is confirmed. Empty pages, temporary gaps, and failures are not terminal. A new notification uses the existing three-dot presentation if the current latest boundary is mounted, otherwise the bottom spinner; these are mutually exclusive. Mounted latest is not equivalent to pinned-to-bottom.
- Preserve tombstone transport, merging, deletion anti-resurrection, recoverable gaps, scannedThrough, hasMore, resolvedAnchorSeq, cursor semantics, and metadata synchronization.
- Coalesce dirty changes. Traverse bottom-up when pinned; otherwise start at the dirty position closest to the viewport. One committed balance handles all dirty data within the stitched update region, then trims outside the retained viewport region with established overscan. Async results schedule a later balance without reentry. Do not remove convergence until a one-pass implementation proves these guarantees.
- Bound contexts use required source/kernel capabilities, not optional calls or require/get compatibility facades. Reassess the DOM resource state model against actual ownership rather than replacing accesses with non-null assertions.
- ChatBoxScroller owns layout requests, dirty state, admission, and consumption alongside geometry and lifecycle. There is no separate scheduler or callback-injected permission/consumer abstraction. Requests merge changes; checkPendingWork runs on requests and relevant state transitions. Consumption detaches the current snapshot before callbacks, retaining arrivals for a later nonrecursive pass. Resize/remeasure/settlement and balance have distinct holds. Panel idle retains dirty work; activation coalesces resumption. preDestroy clears binding work; destruction permanently rejects requests. DOM installation samples current geometry explicitly, without a temporary executable pre-DOM owner.
- Workspace must ultimately own one active INSTANCE identity, exposed through isActive queries instead of duplicate downstream active flags. The current delivered kernel foreground flag remains a migration gap; request ownership correction does not claim that wider identity migration is complete.
- Source signals belong to the panel/source lifetime, not the viewport window. Subscription owners release their consumers through cancellation; do not add binding-identity validation as a second delivery policy. Completing this ownership migration is separate from the scheduler refactor.
- Permanent gaps are ordinary messages, without fetch subscriptions. Recoverable gaps retain gap presentation and subscribe with `watchInterval` on mount. An interval notification—not mount itself—starts both directional fetches. Each side is stored independently; balance replaces the gap and contiguous items on the consumed side, preserving the other side. Gaps never become edge spinners. Edge spinners and three-dot items remain separate subscription items. This wiring is not complete.
- The kernel publishes an ordered renderId list and does not insert message DOM. The parent `@for` owns host order. One `afterRenderEffect` places the kernel elements into those hosts and reports that this render is complete. The kernel measures and corrects `scrollTop` in that callback, before paint.

## Delivery checklist

### Implemented, pending broader integration acceptance

- [x] Typed pool foundation and stable tab identities added.
- [x] Workspace rendering connected to pool for chat and forward.
- [x] Right-neighbor close selection implemented.
- [x] Dialog close handles made required; openDownloads returns DlgRef unconditionally.
- [x] Production RouteService.closeDlg removed and self-close callers migrated to scoped refs.
- [x] Dialog requestBack contract and host registration implemented.
- [x] Per-dialog backdrop rendering implemented.
- [x] Focused dialog tests and Angular application compilation run successfully.
- [x] Remove universal RouteService without a compatibility facade: top-level redirects use AppNavigationService; dialog contracts, registry, and opening belong to dialog management; workspace opens remain in NavStateMachineService.
- [x] Supply the dialog component registry at application/playground composition roots through DIALOG_COMPONENTS, avoiding runtime component/opener import cycles. Preserve guarded `/chat/:threadId` entry semantics and non-router workspace navigation.

- [x] Implement layered boolean back dispatch with global priority, selected-active-instance workspace delegation, panel-local dialog/internal back, workspace hide, and top-level/platform fallback. Share dialog controller implementation and host protocol across global/panel mounts; remove registry-based back search.
- [x] Bind workspace and panel handlers to instance lifetimes; test ignored dialogs, no active panel, hidden workspace, destruction, stale registrations, and dispatch priority.

- [x] Chat permission inputs now derive directly from each pool instance state, not the aggregate chat-active/front/suspended combination. Hidden tab-mode chats keep their bindings; only preDestroy instances retain-unbind. Readiness is remembered per mounted slot across reuse.
- [x] Replace the chromeResize command/epoch and applyChromeResize endpoint with viewportChanged. Kernel viewport correction, demand admission, and balance defer while idle; initialization still loads without active permission. Reactivation drains latest geometry and pending balance.

- [x] Chat and forward lists render from the kernel renderId list. Parent `@for` owns host order; one `afterRenderEffect` places elements and reports completion; the kernel measures and corrects scroll in that callback.
- [x] Add explicit pending/initialized/destroyed DOM scroller ownership for chat and forward history. Preserve pre-DOM viewport invalidation, install idle permission before delivering it, require the kernel in bound foreground/window paths, and invalidate window callbacks on close. Keep initialized idle kernels resident; destruction before initialization is explicit.

- [x] Merge layout request/check/consume ownership into ChatBoxScroller and delete CbLayoutScheduler, including its injected callbacks, default no-op capabilities, and pre-DOM transfer wrapper. Refresh uses kernel admission rather than bypassing holds. Unbind resets pending work, destruction rejects requests, and consumption snapshots prevent reentry/lost arrivals.
- [ ] Replace delivered downstream active flags with a workspace-owned single active instance identity and isActive query throughout panel/kernel/native paths.

### Remaining implementation and verification

- [x] Bounded source-lifetime correction: same-binding chat navigation reuses the existing source and binding-scoped callbacks. Window replacement disposes mounted consumers without destroying the source. Idle transitions retain existing edge consumers; edge results stage until activation, with pending-delivery admission blocking duplicate successor demand.
- [ ] Complete panel-owned internal message collection/dirty-region delivery. Current result staging still lives in the kernel and resets with a window; quote/tail updates are not fully idle-deferred. This bounded correction is not the final data ownership architecture.
- [ ] Integrate uniform special-message subscription capabilities for both edge spinners and gaps; remove direct viewport demand admission. Verify stable-key moves, manual retry, nonterminal empty/gap/failure handling, and three-dot/spinner exclusivity independent of pinning.
- [ ] Separate cancellable initialization consumers from the retained source lifetime. Superseded initialization presentation is unsubscribed, but the source's Promise-based load still uses its binding lifetime; verify per-load cancellation without destroying shared source state.
- [ ] Implement stitched-region all-dirty balance and retained-region trim with protocol/geometry proof before replacing current single-gap admission scheduling.
- [x] Remove component scroller compatibility getters and ScrollerResource.current/require split. Consumers now inspect the readonly discriminated resource context; initialized paths capture its required kernel. Pre-DOM viewport invalidations and destroy-before-init remain explicitly represented, without non-null assertions.
- [ ] Complete captured binding/resource context propagation into mounted row callbacks and the optional jump helper; the removal of access facades alone does not complete that wider ownership audit.

- [ ] Audit pool integration against every lifecycle and mode rule above; remove legacy chat-stage owner/helpers when unused.
- [ ] Rename ChatboxWrapper to a workspace-oriented name and remove stale A/B/chat-only comments.
- [ ] Collapse navigation special cases into explicit tab-mode/non-tab-mode workflows.
- [ ] Verify per-instance active ownership end-to-end, including worker/Rust and native composer.
- [ ] Complete singleton composer service migration and remove chat-pane DOM relocation ownership.
- [ ] Complete unified viewport/idle dirty balance and fresh unread activation handling.
- [ ] Capture/restore required panel state across eviction; verify nested forward authorization and unique reuse.
- [ ] Migrate right-side/aside panels and group actions to panel-owned stack; delete old infrastructure and tests.
- [ ] Audit all dialog callers/providers and remove obsolete route-close comments/test descriptions and compatibility mocks.
- [x] Migrate older root-popup/nav tests from former stack-pop semantics; back dispatch now tests dialog-owned close/ignore.
- [ ] Verify internal confirmation behavior and duplicate back during asynchronous decisions.
- [ ] Implement shared header and tab-mode gestures, tab pull-to-close, unread indication, overflow, localization, and accessible controls.
- [ ] Implement advanced search API integration, panel, stored filters, virtualized paging, and result navigation.
- [ ] Audit ordinary search cursor rules and unified viewport corrections.
- [ ] Verify avatar preference reinitialization and account/session cleanup.
- [ ] Run full relevant tests, application/native/playground builds, and browser/Android interaction acceptance.

## Last reported validation and gaps

### Kernel request ownership correction (latest decision)

- Removed the standalone scheduler implementation and its unit suite. Kernel integration tests now cover coalescing, idle pause/resume, resize settlement release, freeze/thaw, scroll-latest holds, destruction, requests arriving during consumption, and retirement during geometry callbacks. Existing initialization-while-idle tests remain in the kernel suite.
- ChatBoxScroller owns a detached pending-work snapshot and a nonrecursive consumption guard. Resize can proceed during scroll-latest; CSS quiet detection can begin during freeze, while position correction waits for thaw. Balance additionally waits for steady initialization, resize settlement, and scroll-latest completion. Settlement timer identity prevents an old quiet signal from flushing a newly started reflow. Window reset invalidates the consumed snapshot without adding a generation counter.
- ScrollerResource is only an explicit pending/initialized/destroyed DOM owner. Installation always requests current geometry on the real kernel after installing panel permission; pre-DOM notifications need neither a fake scheduler nor a transfer callback.
- Validation: 275 Chromium tests passed across kernel requests, kernel geometry/source integration, DOM resource ownership, real layout, motion, and navigation. Application ngc and development build passed with the existing unused TextFaceComponent warning. Initial runs exposed a settlement checkpoint timing regression (fixed) and test-fixture synchronous empty-window demand/fake-timer issues (fixed before the final passing run).
- Remaining scope: workspace single-active-instance/isActive migration is not implemented; the kernel still receives foreground permission through setActive. Panel collection ownership, uniform special-message subscriptions, and native permission propagation remain open as listed below. Source cancellation, tombstones, gaps, three-dot presentation, balancing/convergence, and motion algorithms were not rewritten. No new compatibility facade or blanket non-null assertions were introduced. No commits. Native/playground builds and interactive acceptance were not run.

Earlier entries below describe historical intermediate architectures and validations, not the current ownership decision.

- Permission/access follow-up: 274 Chromium tests passed across scheduler, kernel, DOM resource, thread component, forward detail, and workspace wrapper. App ngc passed with the existing unused TextFaceComponent warning. Full spec tsc still reports only the existing missing prepareTheme export. A fixture migration initially missed an object shorthand kernel assignment (four failures); its explicit resource installation was fixed and the complete six-suite run passed.
- Scheduler no longer stores panelActive or exposes active/setActive. It reads the kernel owner's delivered permission through a callback, default denied, and owns all balance dirty/coalescing state. The kernel defaults inactive; isolated playground/test hosts explicitly opt in. Workspace pool instance state remains selection/permission authority; forward history now receives that permission instead of installing permanently active. No extra global identity was introduced. Native selection facts still need the separately listed end-to-end audit.
- Removed both private component scroller aliases and ScrollerResource.current/require, including prototype-fixture getter emulation. Resource state is a readonly discriminated lifecycle context; scheduler phase, lifecycle binding, and geometry/motion state accessors remain legitimate observations, not legacy aliases. Optional access remains at pre-DOM/unbound boundaries and some existing row/jump callbacks awaiting captured-context migration.
- Source callback delivery no longer compares lifecycle.binding identity in openMessageWindow; it uses binding cancellation. This is only a bounded improvement: source-owned cancellation must still replace the component delivery guard coherently across HttpItemSource, alternate/demo sources, and their callback contracts. Source protocol and data ownership were not rewritten; no claim of completed source-owned delivery. Full application build, native/playground builds, and interactive acceptance were not run in this follow-up. No commits were made.

- Scheduler lifecycle follow-up: 200 Chromium tests passed across cb-layout-scheduler and chat-box-scroller. Coverage includes queued dirty pause/resume exactly once, pause/cancel during balance, destroyed rejection, retained scheduler identity and execution after unbind/rebind, and resize/scroll-to-latest holds across permission changes. Angular application ngc and development build passed, with the existing unused TextFaceComponent warning.
- This focused refactor removes the kernel's parallel businessActive/balanceDirty fields and nullable scheduler accesses. Existing demand admission still consults the scheduler's panel permission; its fetch behavior, protocol/tombstone handling, gap coordinator, and three-dot presentation were not rewritten. Source signal ownership, special-message subscriptions, binding-identity cleanup, panel collection delivery, and full preDestroy/native/interactive integration remain separate unfinished work. No commits were made.

- Bounded source-lifetime/idle follow-up: 322 Chromium tests passed across kernel, thread component, and both HTTP source suites; 63 pure unit tests passed across scroll layout, offset motion, and workspace pool. Added regressions for retained same-binding source callbacks, idle edge delivery, true-unmount cancellation, and source-preserving window replacement. App ngc and development build passed with the existing unused TextFaceComponent warning. An initial new fixture missed releasePresentation; fixing that mock produced the final passing run.
- No transport, tombstone, cursor, metadata synchronization, or three-dot implementation was rewritten. Existing HTTP source protocol tests passed, but full special-item ownership and panel collection integration remain unchecked above. No convergence loop was removed. Native/playground builds and interactive acceptance were not run in this phase.

- Scroller ownership follow-up: 245 focused Chromium tests passed across kernel, DOM resource owner, thread lifecycle/component, and forward detail. Coverage includes pre-init dirty coalescing, idle installation ordering, destroy-before-init, cancelled initialization and stale source callbacks. App ngc passed (existing unused TextFaceComponent warning). Full spec type checking reports only the existing missing prepareTheme export in theme.service.spec.ts.
- Exploratory tail-activity suite: 9 of 22 tests failed (animation/avatar expectations, missing repository fixture subscription, and ellipsis text); these remain unaddressed, not claimed passing. Its direct prototype kernel assignment was adjusted for the resource accessor. Full native/playground/interactive acceptance was not run.
- Optional kernel reads remain at genuinely pre-DOM presentation effects, global visibility/geometry queries, and unbound teardown boundaries. Mounted row/tail callbacks and shared optional jump helper still need a broader captured-binding audit. Forward history now owns kernel lifetime explicitly but does not yet share all workspace active/idle permissions; unified common panel capability/composer/search work remains incomplete.

- Bounded lifecycle/viewport follow-up: 186 browser tests passed (scroller, chat-pane, workspace wrapper), then 19 passed (chat-pane, pool, native presentation bridge), and the final expanded chat-pane run passed 7. Added idle initialization/latest-geometry reactivation, hidden idle binding retention, per-instance permission, and readiness reuse regressions. App ngc passed after final code changes. Development build passed before the final readiness bookkeeping change. Existing unused TextFaceComponent warning remains.
- This phase does not complete fresh unread/open-seq coalescing: navigation still supplies latestSeq rather than an explicit per-open unread snapshot; new unread-update/explicit-seq activation tests remain required. Search/composer geometry reaches the common ResizeObserver path, but independent composer region animation and all idle asynchronous row updates still need integration auditing.
- Worker/native audit found selection still reported through ConversationList/ThreadStore and ActiveThreadPresentation (desktop native_db_set_active_thread), with Android UnreadAttentionService using SomsFcm. These selection facts are not yet replaced by workspace shown/ready permission end-to-end; no parallel native policy was introduced. Native runtime validation was not performed.
- Workspace rename, full suspended/presentation coordinator removal, singleton composer ownership, required common panel capability audit, and navigation workflow cleanup remain deferred. No claim of complete architecture or project acceptance.

- Layered-back follow-up: 11 focused browser tests passed initially (dispatcher, dialog ownership, workspace, panel host); 65 additional tests passed (navigation fallback, dialog service, root host, chat-pane binding, server configuration). Final expanded run passed 55 tests (dispatcher/dialog/workspace plus forward detail, message header, notification navigation), including a full priority-chain test. App ngc and development build passed with the existing unused TextFaceComponent warning.
- Full spec type checking was rerun: only the existing theme.service.spec.ts missing prepareTheme export remains. Native/playground bundles and interactive browser/Android acceptance were not run in this follow-up. Broader workspace lifecycle, composer, and search migration items remain unchecked; this change does not claim those are complete.

- Dialog migration: 20 focused browser tests and 3 lifecycle unit tests passed; Angular app compilation passed with an existing unused TextFaceComponent warning.
- Full spec type checking was reported blocked by theme.service.spec.ts (prepareTheme export) and thread-navigation-intent.service.spec.ts (set/never typing); reassess rather than assuming these remain unchanged.
- Follow-up implementation removed the navigation aside stack and shell aside slot/motion/layout. More, peer profile, group info, member management, and join requests now use panel-owned dialogs with right-entry presentation, per-entry z-index, and required owner-bound refs. Scoped child popup calls inherit the panel owner; explicit missing scopes fail rather than falling back globally. Notification join requests defer until their panel mounts.
- Validation in this follow-up: 53 browser tests passed across route/nav/root-popup/dialog-back/chatbox-popup; 82 migrated component tests passed across group info, avatar staging, peer profile, join requests, and message header; a subsequent notification/dialog-back run passed 23 tests (including the added inactive-owner/stale-ref test). Three lifecycle unit tests passed. Angular application compilation and development build passed with the existing unused TextFaceComponent warning.
- Full spec type checking now reports only the existing theme.service.spec.ts missing prepareTheme export. An exploratory wider run also exposed a flip-count animation assertion failure; that unrelated test was not changed.
- Architecture split validation: 53 focused browser tests passed across app navigation, dialog manager/back, notification navigation, root/panel popup hosts, and group identity. An additional run passed 59 auth/native-auth, contact-card sharing, and logout-decision tests. App ngc and development build passed with the existing unused TextFaceComponent warning. No RouteService imports, symbol references, or closeDialogAndAbove calls remain under web/src.
- Current gaps confirmed by execution: full spec type checking still fails on theme.service.spec.ts importing missing prepareTheme. Playground ngc fails on upload-showcase.component.ts binding the removed publishedSeq input. A wider browser run found eight chat-input draft binding/admission failures (draftSource fixture and draft-clear expectations); the migrated exact-ref preview-close test passed. Full native/playground bundles and interactive browser/Android acceptance were not run in this split.
- Dual-use embedded avatar editor and friend-invite components retain their pre-existing optional DIALOG_REF injection because they also render inline; no new optional capability or global fallback was introduced. A strict dialog-only adapter split for those embedded surfaces remains to audit.
- Right-panel migration remains unchecked for broader acceptance: slide exit/reversal and responsive visual behavior, all indirect service-opened child dialogs, internal dirty-edit confirmations, playground/native builds, and browser/Android interaction still need auditing. Some old aside-oriented test mock names and shell comments remain to clean up; no claim of full end-to-end completion.
