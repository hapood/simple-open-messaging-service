//! Native launch presentation. Rust owns readiness, expiry and window lifetime; adapters only draw.

use serde::Deserialize;
use std::sync::Arc;
use tauri::Manager;

mod binding;
mod initialization;
use initialization::AppInitialization;

#[cfg(desktop)]
mod platform;

#[cfg(target_os = "android")]
pub(crate) mod android;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Stage {
    Preparing,
    Session,
    Config,
    Interface,
    Slow,
    Failed,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ThemeMode {
    System,
    Light,
    Dark,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Update {
    Stage { stage: Stage },
    Theme { mode: ThemeMode },
    Ready,
    Failed,
}

/// Captured before asynchronous initialization; never resolved again by window label.
#[cfg(desktop)]
#[derive(Clone)]
pub(crate) struct LaunchWindow {
    window: tauri::Window,
    initialization: Arc<AppInitialization>,
}

#[cfg(desktop)]
impl LaunchWindow {
    pub(crate) fn cancellation(&self) -> tokio_util::sync::CancellationToken {
        self.initialization.pending()
    }
}

#[tauri::command]
pub(crate) async fn launch_update(webview: tauri::Webview, update: Update) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("launch updates require the main webview".into());
    }
    let initialization = binding::capture(&webview)?;
    dispatch(webview.window(), initialization, update)
}

/// A builder-local initializer for hosts that create a combined WebView window.
/// The captured instance survives reloads but is never shared with another builder.
#[cfg(mobile)]
pub(crate) fn page_load_handler() -> impl Fn(tauri::WebviewWindow, tauri::webview::PageLoadPayload<'_>) + Send + Sync + 'static {
    let initialization = std::sync::OnceLock::<Arc<AppInitialization>>::new();
    move |window, payload| {
        let webview: &tauri::Webview = window.as_ref();
        let initialization = initialization.get_or_init(|| {
            let dark = webview.window().theme().ok() == Some(tauri::Theme::Dark);
            let initialization = AppInitialization::new(dark);
            let closing = initialization.clone();
            webview.window().on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    closing.close();
                }
            });
            initialization
        });
        if binding::capture(&webview).is_err() {
            if let Err(error) = binding::install(&webview, initialization.clone()) {
                log::error!("launch binding failed: {error}");
            }
        }
        let _ = (payload, initialization);
    }
}

fn dispatch(window: tauri::Window, initialization: Arc<AppInitialization>, update: Update) -> Result<(), String> {
    let handle = window.app_handle().clone();
    handle.run_on_main_thread(move || {
        let Some(presentation) = initialization.apply(update) else { return };
        log::debug!("launch presentation: {:?}, ready={}", presentation.stage, presentation.ready);
        // Lifecycle and rendering share the UI lane; no lifecycle lock crosses platform calls.
        #[cfg(desktop)]
        if let Err(error) = platform::present(&window, presentation.stage, presentation.dark, presentation.ready) {
            log::error!("launch presentation failed: {error}");
        }
        #[cfg(target_os = "android")]
        {
            let mode = if presentation.dark { ThemeMode::Dark } else { ThemeMode::Light };
            if let Err(error) = android::set_theme(mode) {
                log::error!("launch theme presentation failed: {error}");
            }
            if presentation.ready {
                if let Err(error) = android::finish() {
                    log::error!("launch completion presentation failed: {error}");
                }
            }
        }
        #[cfg(mobile)]
        let _ = (window, presentation);
    }).map_err(|error| error.to_string())
}

/// Build only an OS window. No database, keychain or network operation precedes its logo.
#[cfg(desktop)]
pub(crate) fn create_window(app: &tauri::App) -> tauri::Result<LaunchWindow> {
    let window = tauri::window::WindowBuilder::new(app, "main")
        .title("SOMS.im")
        .inner_size(1200.0, 800.0)
        .min_inner_size(390.0, 600.0)
        .visible(false)
        .build()?;
    let dark = window.theme()? == tauri::Theme::Dark;
    let initialization = AppInitialization::new(dark);
    let closed = initialization.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            closed.close();
        }
    });
    platform::install(&window, dark)?;
    window.show()?;
    let launch = LaunchWindow { window, initialization };
    let slow = launch.clone();
    tauri::async_runtime::spawn(async move {
        let cancellation = slow.initialization.pending();
        tokio::select! {
            _ = cancellation.cancelled() => return,
            _ = tokio::time::sleep(std::time::Duration::from_secs(30)) => {}
        }
        let _ = dispatch(slow.window, slow.initialization, Update::Stage { stage: Stage::Slow });
    });
    Ok(launch)
}

/// Bind from the page-load callback before page scripts can send launch reports.
/// Reloads retain this same initialization; they never resurrect a finished or closed launch.
#[cfg(desktop)]
pub(crate) fn attach_webview(launch: &LaunchWindow) -> tauri::Result<()> {
    if !launch.initialization.is_open() {
        return Ok(());
    }
    let initialization = launch.initialization.clone();
    let webview = tauri::webview::WebviewBuilder::new("main", tauri::WebviewUrl::App("index.html".into()))
        .on_navigation(crate::navigation::is_allowed)
        .on_page_load(move |webview, payload| {
            if binding::capture(&webview).is_err() {
                if let Err(error) = binding::install(&webview, initialization.clone()) {
                    log::error!("launch binding failed: {error}");
                }
            }
            let _ = (payload, initialization.clone());
        })
        .auto_resize();
    launch.window.add_child(webview, tauri::LogicalPosition::new(0.0, 0.0), launch.window.inner_size()?)?;
    platform::raise(&launch.window)?;
    Ok(())
}

#[cfg(desktop)]
pub(crate) fn failed(launch: &LaunchWindow, error: &str) {
    log::error!("native launch failed: {error}");
    let _ = dispatch(launch.window.clone(), launch.initialization.clone(), Update::Failed);
}
