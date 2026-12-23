# UI showcase

Run `npm run start:playground --prefix web` or build with
`npm run build:playground --prefix web`. The target name is retained for existing
static hosting and browser tooling, not for compatibility with the old mock chat.

The entry is `web/src/playground/main.ts`. It boots presentation components only.
There is no mock HTTP API, websocket, account store, call system, deployment
wizard, or simulated send pipeline.

## Current coverage

| Scene | Production implementation | Scope |
| --- | --- | --- |
| Compact chat entry/exit | `CompactOverlayMotion` | Timing and reversal; not account navigation |
| Messages and scrolling | `ChatBoxScroller`, `TextRowComponent` | Local arrivals, history paging, bottom following, latest navigation, jump highlighting, mounted-text growth, viewport-height changes |
| Incoming/sending dots | `TailActivityRowComponent`, `SendingTaskIndicatorComponent` | Peer/self, normal/mixed/failed, grouping, overlapping authors, header bio/task counts and successful exit; no live transfer dialog |
| Mentions | `TextRowComponent`, `pulseVisibleMention` | Me/all/other styling and production visibility pulse |
| Quotes | `QuoteBlockComponent` | Text snapshot quote |
| Editor | `ChatEditorComponent` | Mention search, keyboard selection, atomic chips, direct/group mode, formatting, clear, submit output |
| Thread row | `ThreadListItemComponent` | Selection, unread count, pin/unpin, mute, mention, draft, join requests, sending/failure counts |
| Thread order | `mergeThreadItems`, `ThreadListItemComponent` | Pin insertion and newer ordinary activity; no conversation service |
| Thread window | `ThreadListComponent`, CDK virtual scroll | Fixed list, virtual scrolling, search/missing matches, loading/error states, retry output, and pinned-to-unpinned snapshots through the full list; no repository load, sync, or navigation |
| Album growth | `ChatBoxScroller`, `mergeAlbumItemsAtBoundary`, `absorbAlbumTail`, `MediaRowComponent` | Separate image arrivals fold into the mounted album; bottom following and history anchoring use the kernel measurement |
| Image albums | `MediaRowComponent`, `layoutAlbum`, `AlbumMediaCellComponent` | Single/multiple images, mixed image/video/audio/file, append, aspect-ratio changes, self/peer, gallery card, cell navigation output |
| Media states | `MediaDownloadOverlayComponent`, `MediaThumbnailComponent` | Pending, progress, stalled, failed, ready; broken/restored thumbnail; frame crop |
| Sticky avatars | `createMsgCbElement`, `computeRowFlags`, `ChatboxStickyOverlaysComponent` | Sender handoff, kernel trimming with preview-sized thresholds, and self sticky-avatar visibility policy |
| Sticky dates | `DateRowComponent`, `StickyDateOverlayComponent`, `createUnreadDivider`, sticky-date helpers | Finite-window scrolling, inline/floating handoff, date changes and fade, unread-divider collision; no virtual trimming |
| Window status | `MessageWindowStatusComponent` | Loading, history failure, jump failure, missing message, empty thread; same component as the message thread |
| Login form | `LoginComponent` | Password/OTP tabs, visibility, registration affordance, production submit-failure path; no session or QR exchange |
| Login gate | `LoginPageComponent` | Loading, unreachable, cancelled copy, production retry, reconfigure output; no live `/config` request or native cancel button |
| Transfers | `UploadDetailDialogComponent` | Uploading, failed, sending-message, and empty snapshots; local image fixture uses production blob preview creation and switches back to the file icon; manually held/resolved/rejected action promises exercise production pending/error feedback without execution |
| Errors | Production 404/403 pages | Inert page previews |

Fixtures supply inputs, never replacement component templates or animations.
`ShowcaseRuntime` provides fixed-input local storage and observable transport
fixtures for presentation scenes without emulating a live backend or owning
persistent account state.

## Remaining coverage

The showcase is not an exhaustive application regression suite. Its fixed-input
scenes cover presentation behavior rather than live account or transport workflows.

The regression test `keeps the sticky date after its original separator is trimmed`
now passes normally: the shared overlay seeds missing leading date context from
kernel-provided row data and geometry rather than requiring a mounted separator.
The browser covers same-day trimming. Overlay unit tests additionally cover
next-day separator crossing/reversal, restoration of a prepended separator,
unread obstruction/recovery, and clearing context for gap/empty windows. A separate browser test crosses a day boundary in the real virtual window,
then scrolls back through older paging, verifies the first row remounts, and
checks that the earlier floating date is restored.
The sticky-date component's Chromium test also exercises an actual CSS exit
transition at an intermediate time, reverses it without an opacity reset, and
checks synchronous text replacement on the retained element.

The full-list preview triggers production pin-exit handling. A browser test pauses
the real badge animation at its midpoint, checks opacity and transform while the
row retains its slot, then finishes the animation and verifies slot release and
virtual unmounting. A dedicated browser test observes
production preview URL revocation on both replacement and scene destruction,
while preserving the real browser cleanup operation. The transfer
dialog maps upload inputs to uploading or failed. Its unreachable completed
presentation branch has been removed; the separate send-completed-parts action
retains its existing business behavior.

QR authentication, native-only connection cancellation, live calls, and actual
account/send/navigation workflows are outside these fixed-input previews. Do not
claim isolated row or motion-controller previews cover their parent business
orchestration. Extract production presentation boundaries when needed rather than
reintroducing the removed mock system.

The previous mock-chat browser suite was removed with its fixtures. The new browser
smoke test is `test/browser-e2e/playground/showcase.spec.ts`; source contract tests
live beside the finite fixture source. Production component/kernel tests remain
beside their implementations.
