# Native launch presentation

## Host coverage

Desktop (macOS, Windows, Linux) creates its primary OS window and installs a
static native launch layer before opening client storage or constructing the
WebView. Android keeps a static native logo until Rust tells the current
Activity to dismiss it.

All native launch covers and the initial Angular launch frame follow the
operating system theme so the native-to-web handoff is seamless. Stored user
theme preferences are restored asynchronously from the database by
`ThemeService` after the web surface takes over. Reduce Motion disables web
brand-intro and dismissal transitions.

## Ownership and readiness

- [Rust launch owner](../../src-tauri/src/launch/mod.rs) owns desktop launch
  identity, readiness, slow-start notice and closed/completed guards. Android does
  not use that window identity. Its adapter commands only the current Activity, and
  destroyed activities ignore them. A timeout changes status; it never reveals an
  unready renderer.
- [AppKit adapter](../../src-tauri/src/launch/macos.m) draws and animates an overlay
  retained by the primary window. There is no second browser or splash window.
  It does not read preferences, restore sessions or decide when to dismiss.
- [Renderer bridge](../../web/src/app/services/native-launch.ts) reports presentation
  facts through the injected platform adapter. Ready releases the static HTML and
  native covers after Angular renders its launch surface and yields two frames.
  It is not a session, route or update-health acknowledgement. Android additionally
  waits for the WebView visual-state callback. Recovery is interactive below the logo
  while initial navigation remains gated. Only the subsequent transition to routed
  content waits for navigation, relevant login configuration and Angular stability.
  First-run `/config` does not request remote login configuration.
- Storage initialization runs off the macOS event thread. Attaching the sole child
  WebView and restoring overlay stacking occur in the same main-thread callback.
  Native calls are never made while holding the launch-state mutex.

Do not force AppKit drawing or flush Core Animation transactions from Tauri's
setup callback: drawing can re-enter Tao while its event-handler lock is held.
Return to the OS event loop to render the prepared native layer instead.

The macOS dependency pins Tauri 2.12.5 because creating a native-only window and
attaching its child WebView currently requires Tauri's `unstable` feature. Recheck
this integration when upgrading Tauri.

A bootstrap failure leaves an explanatory native status and a working window
close action rather than exposing a blank page. An indefinitely blocked external
operation, such as a Keychain permission prompt, remains covered; it is not treated
as successful renderer readiness.

## Focused validation

```sh
npm run test:native-contracts
cargo test --manifest-path src-tauri/Cargo.toml --lib launch::tests
npm --prefix web test -- \
  --include 'src/app/services/native-launch.spec.ts' \
  --include 'src/app/services/theme-bootstrap.spec.ts' \
  --include 'src/app/app.component.spec.ts'
```

The standalone macOS test does not open application databases, use Keychain or
contact a backend. It tests native layering, resize, theme updates, animation
cleanup and a real WKWebView whose JavaScript thread is deliberately blocked:

```sh
clang -fobjc-arc -fblocks -framework AppKit -framework QuartzCore -framework WebKit \
  src-tauri/src/launch/macos_test.m -o /tmp/soms-launch-presentation-test
/tmp/soms-launch-presentation-test /tmp/soms-launch-preview.png
```

For manual packaged-client validation, cold-launch both signed-in and first-run
states, check both themes and Reduce Motion, resize during launch, and close while
storage or the renderer is still loading. A normal first frame must contain native
artwork; no wall-clock deadline may reveal the WebView before it reports readiness.
