# Composer session

Status: design accepted, implementation in progress.

## Goal

Separate composer business state from composer presentation. One session
contract owns drafts, quote references, link-card generation, mention
validation, send serialization, voice policy and persistence timing. Every
presenter (Web Tiptap, Android EditText) owns its local edit buffer and reports
only coarse session boundary actions; none of them owns business rules.

The application is unreleased. This design replaces the existing composer
contracts outright; no compatibility readers, draft migrations or dual paths
are kept.

## Runtime ownership

| Host            | Session owner | Presenter       | Channel                            |
| --------------- | ------------- | --------------- | ---------------------------------- |
| Android         | Rust          | Kotlin          | JNI lease (as `RustMentionBridge`) |
| Tauri desktop   | Rust          | Web (Tiptap)    | Tauri IPC                          |
| Browser / PWA   | TypeScript    | Web (Tiptap)    | In-process                         |

The Web client reaches the session only through a new platform capability,
`PlatformBridge.composer`, selected by `platform.factory.ts` like every other
capability. Components never branch on `platform.kind` for composer behavior.
The browser adapter wraps the TypeScript session; the desktop adapter forwards
to Rust commands; on Android the WebView is not a composer presenter—it drives
binding lifecycle (`attach` / `detach` / `setBounds` / `setEnabled` /
`setVisible` / `setQuote` / `appendText`) and handles host-level UI requests
emitted by Rust.

Rust and TypeScript implementations are kept equivalent by a shared JSON
fixture suite (canonical text ⇄ segments, preview presentation, quote state
transitions, voice policy) executed by both `cargo test` and Vitest.

## Zero-keystroke session contract

Typing, deletion, cursor movement and IME composition stay 100% local to the
presenter's edit buffer (`Tiptap` / `EditText`). No per-keystroke draft or
selection events cross JNI, IPC or storage.

```text
Presenter / Host -> session
  attach(contextId, threadId)            -> Snapshot
  setDetectedLink(contextId, url | null) // debounced (500 ms) URL candidate change only
  openLinkCard(contextId, segments)      // user tapped link action
  retryLinkCard(contextId, segments)
  sendLinkCard(contextId, generationId)
  setQuote(contextId, seq)
  clearQuote(contextId)
  activateQuote(contextId)               // emits jumpToQuote host event
  appendText(contextId, text)            // paste-accompanied text
  send(contextId, segments)              // validates quote, serializes, clears draft, admits send
  detach(contextId, segments)            // the single save exit

Session -> presenter
  replace(Snapshot)                      // attach, post-send clear, appendText
  quote(QuoteView)
  link(LinkView)
  sendRejected(reason: 'quote-missing')

Snapshot  = { contextId, segments, quote: QuoteView | null, link: LinkView }
Segment   = { kind: 'text', text } | { kind: 'mention', id, label }
QuoteView = { seq, state: 'loading' }
          | { seq, state: 'ready', preview: MessagePreviewPresentation }
          | { seq, state: 'missing' }
```

- Every command and event carries `contextId`; a detached or superseded context
  rejects late commands and late async completions.
- Keyboard-surface orchestration (system IME / emoji panel handoff, inset
  animation) stays in Kotlin: it adapts an OS input capability and holds no
  business state.

## Native -> WebView host events (`PlatformBridge.composer`)

`window.__SOMS_COMPOSER_EVENT__` and `SomsBridge.eval` for composer events are
removed. Rust emits host requests over the standard native event channel
(`listenEvent('native-composer-host')`), scoped by `sessionId` and `contextId`:

| Event `kind`     | Payload                                              | WebView host responsibility                                              |
| ---------------- | ---------------------------------------------------- | ------------------------------------------------------------------------ |
| `geometry`       | `{ contextId, composerHeightPx }`                    | Update chat bottom clearance and `--soms-composer-height`.               |
| `interaction`    | `{ contextId }`                                      | Dismiss non-modal Chatbox panel overlay (`panelDialogs.handleBack()`).   |
| `openLinkCard`   | `{ contextId, url, text, generationId? }`            | Open `LINK_CARD_GENERATION` dialog; confirm/retry calls session.         |
| `pickAttachment` | `{ contextId, source: 'gallery' \| 'file' }`         | Run `NativeUploadService.pick()`, multi-send confirm and transfer queue. |
| `pickContact`    | `{ contextId }`                                      | Open `CONTACT_PICKER` dialog and enqueue contact card send.              |
| `confirmPaste`   | `{ contextId, files: NativeUploadSelection[] }`      | Open Chatbox paste confirmation dialog.                                  |
| `jumpToQuote`    | `{ contextId, seq }`                                 | Run `loadWindow({ kind: 'message', seq })` on the active Chatbox.        |
| `sendRejected`   | `{ contextId, reason: 'quote-missing' }`             | Keep draft intact and surface localized toast warning.                   |
| `admitTextSend`  | `{ sessionId, threadId, clientMessageId, content }`  | Enqueue into `ThreadSendOutbox` (same admission pattern as voice/files). |

Outbox execution and 3dot / header sending indicators continue to be driven by
`ThreadSendOutbox` as the single runtime authority, matching the existing voice
(`NativeRecordingAdmissionService`) and file upload admission flow.

## Draft format

```text
ComposerDraft {
  threadId,
  text,            // canonical PURE_TEXT text: escaped plain text plus
                   // [@label](somfp://user/<ns>/<account>) entities
  quote?: { seq },
  updatedAt,
}
```

- `text` is the canonical entity-encoded string; `send` wraps it into the
  `PURE_TEXT` JSON envelope (plus `quote` coordinate when present) with no
  second escaping pass.
- Ephemeral server link-card generation handles (`generationId`, `expiresAt`)
  are never persisted in drafts: URL candidates are derived from `text` via
  `detectComposerUrls`, and active in-memory generations remain indexed per
  `(threadId, url)` only for the lifetime of the running session.
- The conversation-list draft preview uses the existing `toDisplayText`.
- Presenters convert only between `Segment[]` and their native document
  (Tiptap paragraph/hardBreak/mention nodes; Kotlin Spannable mention spans).
  The session converts between `Segment[]` and canonical text.
- `AccountComposerDraft.html` and every HTML draft path are removed.
- Desktop persists drafts like every other host.

Persistence happens once per effective focus exit through `detach` (thread
switch, disable, workspace hide, tab close, host background). Writes are
serialized per account/thread, capture account/session identity at enqueue
time, and publish the affected thread to the preview projection only after
commit. Clear after send follows the same commit path.

## Quote references

The draft stores only `quote.seq` (local thread seq); hosts notify the
session with only a seq. The session resolves its presentation through the
existing storage and request code:

1. On every attach (including re-attach of the same thread), first subscribe
   to the thread-filtered tomb commits (`SourceTombs`), then read the target
   with the repository's `readQuoteTarget(threadId, { kind: 'local', seq })`.
2. If the local slot is absent, use the existing quote request path
   (`queryServerQuoteChain` with `take: 1`, committed via `commitTargets`)
   and re-read. Request coalescing and gap handling remain in that code; the
   session adds none of its own.
3. A tomb is terminal. Later reads cannot move a `missing` quote back to
   `ready`.
4. Preview is text only: `deriveMessagePreviewPresentation` semantics. Rust
   gets an equivalent port covered by the shared fixtures; presenters localize
   the semantic kind (transloco / Android string resources).
5. The preview offers delete (`clearQuote`) and activation (`activateQuote`),
   which emits `jumpToQuote` to run the bound chat surface's message jump.

On `send`, if the quote is `missing`, send is rejected with
`sendRejected('quote-missing')`; the draft is kept and the presenter shows the
reason. The user removes the quote explicitly to proceed. Otherwise `send`
emits the canonical text together with the local `quoteSeq` so
`ThreadMessageSendController` wraps `{ text, quote: { seq } }` for the server.

## Composer avoidance

`ComposerActivation.acquireAvoidance(owner): () => void`. The composer is
hidden while any lease is held and reappears when all are released. Avoidance
never unmounts the presenter, detaches the session or clears the draft.

Lease holders: the Chatbox dialog stack (one lease while non-empty),
selection mode, and full-screen calls. The paste confirmation panel becomes an
ordinary Chatbox dialog and is covered by the dialog-stack lease; its separate
`pasteOpen` flag and `nativeComposerOccluded` aggregation are removed.

## Editor schema

Tiptap is restricted to Document, Paragraph, Text, HardBreak, Mention and
Placeholder. Formatting that cannot be sent cannot be entered. The mention
suggestion list becomes an Angular overlay driven by the suggestion plugin
lifecycle, using transloco and the shared avatar component; the global
`.cb-mention-item--active` query is removed.

## Primary action and voice policy

The send key remains a combined send/microphone control. Policy constants
live in the session contract and are shared by every presenter:

| Draft state | Tap  | Hold threshold | Hold feedback                         |
| ----------- | ---- | -------------- | ------------------------------------- |
| Empty       | —    | 320 ms         | Start recording                       |
| Non-empty   | Send | 500 ms         | Icon switches to mic + haptic, record |

Minimum duration, 60 s cap and release send/cancel decisions belong to the
session. Recording capture (`MediaRecorder`, Android recorder) stays in the
platform layer.

## Presenter decomposition (Web)

`ChatInputComponent` keeps layout and intent forwarding only. Extract:

- `EmojiPickerComponent` (grid, recents via `PreferenceStore`);
- a headless voice gesture/capture controller exposing read-only signals;
- quote preview and link action as views of session state.

## Legacy viewport & IME cleanup

- Replace `window.__SOMS_VIEWPORT__` `evaluateJavascript` pushes with the
  standard native event channel via Rust, preserving the existing
  `InputPanelGeometry` and pre-R `LegacyPanelStability` observation timing
  unchanged so no platform regression is introduced.
- Remove legacy Web-driven IME control remnants: `PlatformShell.setImeVisible`,
  `PlatformKeyboard.setVisible`, `KeyboardInsetService.setVisible`,
  `KeyboardInsetService.setLayoutOverride`, and `MainActivity.setImeVisible`.

## Removed

- `ComposerDraftChange` / `composer-input.contract.ts` per-keystroke selection
  and composition reporting.
- `NativeComposerDraftController`, native draft/link handling in
  `ChatboxComponent`, and `serializeNativeComposerText`.
- `window.__SOMS_COMPOSER_EVENT__` and `window.__SOMS_VIEWPORT__`.
- `ChatInputComponent` draft restore/save and link-generation state.
- The `[composer-prefix]` content slot.
- `ComposerDraftService` HTML storage and the desktop persistence exclusion.

## Implementation order

1. Shared fixtures & pure codecs: canonical text ⇄ segments, preview
   presentation, voice policy constants (verified in both `cargo test` and
   Vitest).
2. TypeScript composer session & browser `PlatformBridge.composer` adapter.
3. Rust composer session, Tauri commands/events, desktop adapter, Android JNI
   lease, plus viewport event channel & legacy `setImeVisible` cleanup.
4. Web presenter migration (minimal Tiptap schema, Angular mention overlay,
   `EmojiPickerComponent` & voice controller split, quote bar, avoidance
   leases, paste dialog).
5. Kotlin presenter migration to the JNI session.
6. Delete all removed paths and update/clean tests.

## Validation

- Fixture parity in Rust and TypeScript.
- Session: detach/re-attach same thread, late quote read after tomb,
  missing-quote send rejection, persistence ordering after send.
- Playground: draft and quote survive thread switch; avoidance leases nest.
- Android device validation is required for the JNI presenter and viewport
  events; browser tests do not establish it.
