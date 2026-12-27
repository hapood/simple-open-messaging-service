# Application history navigation

## Status

Accepted target architecture; history scheduling, Home initialization and native root policy are not implemented. Existing UI Back dispatch and URL mirroring remain transitional. Native direct UI dispatch has been disconnected; its ingress currently reports an explicit scheduler TODO and performs no Back action. The removed Android finish-on-root bridge is not replaced by a working background command yet: unconsumed Back currently does nothing.

## Ownership

The target architecture replaces Angular Router with application-owned URL parsing, page mounting and navigation admission. Router removal is not implemented yet. Existing 403/404 actions use AppNavigationService and no longer infer Back from history.length. Playground is outside this migration.

Install navigation handling and one prevention stub at application initialization, before interaction, not only on entering Home. The stub is excluded from business depth. Refresh/remount must not accumulate stubs. History from before application entry cannot be erased by replacement.

Unauthenticated login is the page root. Direct register/config entry establishes a login predecessor so Back returns to login. These are explicit page layers, distinct from anonymous dialog placeholders; the earlier blanket replace-only page rule is superseded. Valid authenticated restoration ignores authentication-page URL selection and enters Home, while retaining separately validated thread/notification intents. Login success removes authentication return layers. Do not treat merely having stored credentials as successful admission.

Global means page-global, not application-global. Each page owns its own DialogRef stack and popup host, using the same implementation and application-wide anonymous depth scheduler. Page replacement destroys the old owner, releases refs without business results, and automatically submits its remaining negative depth exactly once. The page switcher must not duplicate stack clearing or subtraction.

Home, login, register, forced-password and error pages attach PageDialogScopeDirective and mount their own RootPopupComponent. The standalone configuration entry uses ServerConfigRouteComponent to own its scope; the reusable configuration form does not create a page stack when embedded. The application-root popup mount and root-provided GlobalDialogController are removed. DialogService opens on its injected Chatbox/page owner, not through the navigation singleton. Root-owned callers without a page fail explicitly pending handoff. Authentication overlays and history delta execution remain TODO; no completed counting integration is claimed. Angular Router remains transitional until application-owned page admission/rendering replaces it.

Business history entries are anonymous and interchangeable. They encode depth, not dialog identities or restorable window state. Actual DialogRef stacks and Workspace presentation remain authoritative. Global dialogs precede visible Workspace; hidden Workspace does not consume Back. Each top dialog interprets Back and may delegate to its children rather than closing immediately.

Chatbox owners submit depth changes when activated/deactivated and when their internal stack changes. Deactivation removes participation, not windows. Destruction must release participation even if deactivation was skipped. Global stack owners submit their changes. Compact visible Workspace contributes one layer; wide Workspace does not. Mode-driven closures and Workspace transitions must participate in the same accounting.

## Configuration overlay migration

Authentication observes ServerConfigurationWorkService for admission blocking and start/end notifications, not popup visibility. ServerConfigDialogService is now page-provided and opens ServerConfigDialogComponent on the page's actual global stack. The application-root overlay and its visibility state are removed. The business dialog owns its frame and delegates Back to the configuration form; embedded forms no longer register a separate global Back handler.

Page dialogs follow the page owner, not the current session. Panel dialogs follow their bound content. Session-owned business operations must enforce their own admission and cancellation. Authentication and explicit logout interactions do not inherit a previous session’s abort signal. Home owns the logout decision and retry windows through its existing page stack; the profile window may close before either opens.

DialogRef exposes closed$, a single replayed release reason (close, stack-cleared or owner-destroyed), then completes. Parent work cancellation does not emit closure. No controller destroyedSignal or separate releasedSignal is exposed. Popup owners detach entries before release notification; page destruction prohibits reopening on that owner. Business results remain separate and suppressed on teardown.

Configuration admission begins before opening the ref, so synchronous pre-login work invalidation precedes capture of the dialog's work. The opener subscribes to closed$ to end configuration work: ordinary close may resume QR, while clearing/destruction does not. Failure to open releases the barrier without resuming. TODO: Verify concurrent page replacement/configuration admission and commit-time teardown before claiming runtime completeness.

### Outstanding commit boundary

Rust server configuration commit already runs in an owned worker with transition admission through persistence and endpoint selection. Losing the IPC observer does not roll it back. Renderer origin synchronization currently happens in a subscription tap and can therefore be skipped on page teardown. TODO: observe committed native configuration independently of the dialog, and separate the editing barrier from outstanding commit ownership. Do not solve this with a detached renderer promise or by keeping destroyed UI alive. The standalone configuration-status query now detaches on component teardown; native Promise IPC cancellation is not claimed.

## Independent startup recovery

Database recovery belongs to the Angular launch surface below the logo, outside page dialogs and history-depth accounting. After its first paint, the injected launch adapter releases the static cover independently of session recovery and navigation. A cache rebuild requires explicit consent and retains the authenticated session; a full login reset is a separate decision.

## Settings dialog ownership

Settings now uses one SettingsDialogComponent across Shell layouts. The opener only supplies initialCategoryId; there is no external compact/desktop component selection or mode-change closure. Selection, single-column detail navigation and Back belong to the dialog. Invisible categories are excluded from displayed detail; visible fallback selection is local. The obsolete mobile SettingsComponent and navigation-owned category stack are removed.

The category registry remains a reusable Settings-local function, not a second window controller. A single-column Back can return to the category list without closing the dlg; the future history scheduler must reconcile that unchanged popup depth. Keyboard/focus, animation, responsive geometry and actual template/runtime validation remain pending; syntax checks do not establish visual acceptance.

## Application navigation contract

[application-navigation.contract.ts](../../web/src/app/services/navigation/application-navigation.contract.ts) records the unimplemented application entry: page/ready signals, explicit login/register/config operations, shared Workspace open/switch operations and queued Back requests. Startup/session lifecycle methods remain separate from UI commands. Notification admission reuses ThreadNavigationIntent and must adapt the existing coordinator rather than create another pending-intent store.

Forced password change remains a required admission stage after login when indicated by authoritative session state; it must not be bypassed by the general authenticated-to-Home rule. Unknown and forbidden URL handling remain explicit page targets. No implementation/provider is wired for this contract; AppNavigationService still uses Angular Router and replace-only transitions pending migration.

## Workspace navigation API

The unconnected target contract is [workspace-navigation.contract.ts](../../web/src/app/services/navigation/workspace-navigation.contract.ts).

- `openThread(threadId, { tab?: true })` first reuses existing content; absent the option, follow the current tab mode. Non-tab opens replace slot zero or create it. Pool acquisition remains Workspace-owned.
- `openSearch(conditions, options)` always creates new search content, even for identical conditions. Editing an existing search does not open another tab.
- `openForward(target, options)` uses existing forward identity/reuse rules and preserves root authorization inputs.
- `switch(tabId)` looks up existing tabs in either mode; missing targets fail rather than opening. Restore evicted hosts without replaying explicit-open effects. Non-tab switching moves the target to slot zero without enabling tabs.
- Active content is the selected tab in tab mode, slot zero otherwise, or absent for an empty list. Tab-mode exit normally retains only the active tab.
- The URL represents only active content: thread ID, live search conditions, or forward locator. No tab mode, tab list, pool state or closure cache. Active search edits replace the URL; inactive edits do not overwrite it. Initial search restoration inputs are not a substitute for live conditions.
- `adjust(delta)` accepts integer increments/decrements. There is no setDepth, per-owner depth registry or dialog identity in placeholders. Owners prevent duplicate subtraction; the scheduler accounts for browser movement already consumed.
- Cold URL targets and validated notification intents converge on the same open operations. Preserve session identity, deduplication, acknowledgement and authorization. No URL is an access credential.

## Scheduler TODO

- Implement one application-wide Back/Push executor. Owners decide depth changes; the executor does not reconstruct a second window stack.
- Serialize asynchronous traversal and synchronous pushes. A successful traversal event, not a fixed timeout, advances the queue. Out-of-range and cancelled traversals must not strand waiters.
- Separate internal synchronization from user Back; a browser traversal followed by dialog closure must not consume history twice.
- Handle a dialog consuming Back without closing, rapid owner changes, and multi-entry user traversal.
- Move the existing chat URL replacement into the executor; retain deep-link and notification admission.
- Keep the prevention stub outside business subtraction. Never interpret a missing response as permission to leave.
- Define Forward normalization explicitly; anonymous entries do not authorize resurrection of released refs or resources.
- Validate Navigation API support and cancellation for supported browser versions. Cancellation is conditional, not a universal lock. Unsupported/interrupted traversal needs an explicit compatibility policy before enabling the feature.
- Coordinate logout with queued work: stop admission, reconcile Home entries, invalidate old navigation work, and preserve the one-login environment teardown/recreation boundary before the login route. Replace alone does not erase placeholders.

## Platform Back

Browser user traversal enters through navigation events. At the Home business root the same-document prevention traversal is cancelled. Document exit may request a browser-controlled beforeunload prompt; this is best effort, not a correctness guarantee. Multi-entry jumps, external navigation and tab closing need not be forcibly prevented.

Android system Back notifies the JS hook, which submits a request to the shared scheduler. The scheduler queues it or calls history.back(); browser navigation events then dispatch business Back. The hook must never directly dismiss UI layers. JS is the single executor for programmatic history operations: do not add a native check-then-WebView.goBack protocol. An absent/unready hook does not permit exit. Neither WebView.canGoBack nor a cached JS permission boolean determines business root. Existing native IME/composer resource handling and predictive gesture observations must be audited without removing OS-level safety blindly.

When JS reports a valid root request, Rust owns native policy: Android backgrounds the task; desktop root Back does nothing. Kotlin executes an explicit OS command and validates adapter lifetime; it does not own a second dialog/navigation state machine. Root policy and background capability are distinct.

## Uniform host capabilities

Every platform exposes the same required interface. No optional method or optional chaining may hide missing wiring. Supported operations execute; unsupported operations reject with UnsupportedCapabilityError. Supported but unimplemented operations fail explicitly as unimplemented.

The background capability means task backgrounding on Android and window minimization on desktop. Web cannot minimize its browser and rejects the operation. Desktop/Web root Back does not invoke background: that is invocation policy, not a no-op capability implementation. Explicit application exit remains separate and must not be used for root Back.

The current contract lives in [application-host.ts](../../web/src/app/services/navigation/application-host.ts). Native RPC and OS adapters remain TODO. The existing [Back dispatcher](../../web/src/app/services/app-back-dispatcher.service.ts) still dispatches synchronously and is not the scheduler described here.

## Scheduler state and admission TODO

The executor needs explicit uninitialized, ready, traversing, leaving and disposed states. A missing Home initialization is not equivalent to business depth zero. No native root decision may be inferred from an unready dispatcher returning false.

A depth adjustment is not a Back intent: owner activation changes participation without closing any dialog, while a Back intent delegates to current UI business handling. Keep those inputs distinct. During traversal, queue new inputs rather than executing synchronous pushes against an unfinished move. Track completion/cancellation explicitly; do not use a fixed delay or assume every next popstate belongs to an internal request.

Owners must release their contribution exactly once on deactivation or destruction. Actual DialogRefs retain window identity; anonymous history entries must not grow a parallel dialog registry. Preserve lower mounted/inert windows and inactive Chatbox windows independently of their current history participation.

Ingress ownership must also be released at application destruction. The current dispatcher now unregisters only its own native hook and clears registrations on destruction. It still has no readiness gate or asynchronous scheduling. Its native hook reports a TODO rather than invoking synchronous UI dispatch. The UI dispatcher's boolean result is not a native root acknowledgement.

## Validation required

Independent Chrome experiments found that interleaved go/back and push calls do not reliably implement arithmetic depth updates; serialized controls did. Android WebView 126 showed successful cancellation once, but repeated runs also showed unexplained host/history discrepancies and a non-cancelable traversal. These probes do not establish production Tauri support.

Validate initialization, repeated Back, user interruption, close buttons, hidden-owner stacks, mode changes, Forward, refresh, logout, and host background/resume. Test actual Android system Back and supported desktop/WebView engines, not only desktop viewport emulation. Tests/specs were intentionally not modified during this architecture cleanup.
