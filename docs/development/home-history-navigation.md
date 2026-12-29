# Home navigation and Back

## Page admission

Angular Router owns top-level page matching, guards and mounting. Login, registration, server configuration, forced password, forbidden and unknown pages remain separate. Stored credentials alone do not establish successful admission. Keep session termination and application environment recreation independent of browser history.

The list (`/`) and `/chat/:threadId` use one guarded Home route configuration. On mount Home reads the route snapshot once. A valid chat ID executes `openChat`; changing the address later does not execute another open. Notification activation remains under its existing validation, deduplication and acknowledgement rules. A URL never grants access.

## Workspace commands

Open, switch and close commands select content directly. Chat selection replaces the address with `/chat/N`. The list and details without a supported deep link use `/`. A missing chat thread ID does not imply an empty Workspace. Forward and quote content retain their own identities and authorization requirements. Do not store a tab list, message position, pool state or popup identity in browser history.

Opening a thread can request positioning even if already mounted. Switching tabs restores the selected content without replaying explicit-open effects. Future deep links should extend the same Home route, initial command parsing and command-owned address updates, not add reactive route subscriptions.

## Back

Home mounts one browser Back catch point. For an ordinary traversal within Home, restore the current address with `pushState` and dispatch one Back to the current UI. Unconsumed browser Back at the Home root does nothing. Remove the listener on Home destruction. Browser history length is not business state; neither dialogs nor Workspace contribute depth. There are no programmatic history traversals to reconcile. This is not a guarantee against cross-document navigation, closing a tab or jumping multiple entries.

Android system Back enters the shared dispatcher directly. Preserve native IME, Composer and predictive gesture handling. Only an unconsumed request at a ready Home may invoke platform root policy. Android backgrounds the task; desktop root Back does nothing. Explicit exit is separate.

## Dialogs and session lifetime

Global means page-global. Each page owns its PageDialogScopeDirective and RootPopupComponent. Panel dialogs belong to their Chatbox. Page destruction releases outstanding refs without business results. DialogRef `closed$` replays its release reason once. Session-owned operations must independently enforce cancellation. Login and logout decisions are not owned by the session being ended.

The page dialog receives Back before visible Workspace. Hidden owners retain their windows but do not consume Back. The top dialog may handle a child transition without closing, such as Settings returning from detail to the category list. Browser history does not need to know the result.

ServerConfigDialogService opens on the page stack; ServerConfigRouteComponent owns the standalone configuration entry. ServerConfigurationWorkService controls admission independently of overlay visibility. The native configuration worker owns commit through persistence and endpoint selection. Renderer observation of a completed commit after dialog teardown still needs independent verification. Startup database recovery remains outside page dialogs and requires explicit cache rebuild consent.

## Validation

Check cold list and chat entries, the first and subsequent Back, tab selection, detail content without a chat, repeated root Back, nested dialogs, logout, refresh and leaving Home. Verify that the same Home and list nodes survive and the final address matches the active command. Exercise browser traversal and Android system Back separately.
