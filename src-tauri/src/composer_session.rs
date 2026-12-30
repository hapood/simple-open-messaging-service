//! Unified Rust composer session owner for Desktop (Tauri IPC) and Android (JNI lease).
//! Owns drafts, quote resolution + tombstone tracking, link-card metadata tracking,
//! send validation/canonicalization and single-exit persistence on detach.

use crate::composer_codec::{
    composer_canonical_to_display_text, derive_composer_quote_preview, normalize_composer_segments,
    parse_composer_segments, serialize_composer_segments, trim_composer_segments, ComposerSegment,
    MessagePreviewPresentation,
};
use crate::native_db::account_state::{
    upsert_or_remove_composer_draft, AccountComposerDraft, AccountComposerDraftQuote,
};
use crate::native_db::attention::FeedIntent;
use crate::native_db::messages::{
    put_cached_messages,
    quote::{read_quote_target, HistoryAnchor, QuoteEvidence},
};
use crate::ServerSessionState;
use rusqlite::TransactionBehavior;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::Emitter;
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ComposerQuoteView {
    Loading {
        seq: i64,
    },
    Ready {
        seq: i64,
        preview: MessagePreviewPresentation,
    },
    Missing {
        seq: i64,
    },
}

impl ComposerQuoteView {
    pub fn seq(&self) -> i64 {
        match self {
            Self::Loading { seq } | Self::Ready { seq, .. } | Self::Missing { seq } => *seq,
        }
    }

    pub fn is_missing(&self) -> bool {
        matches!(self, Self::Missing { .. })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerLinkView {
    pub url: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon: Option<String>,
    pub triggered: bool,
}

impl ComposerLinkView {
    pub fn idle() -> Self {
        Self {
            url: None,
            status: "idle".into(),
            generation_id: None,
            expires_at: None,
            favicon: None,
            triggered: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerSnapshot {
    pub context_id: String,
    pub thread_id: i64,
    pub segments: Vec<ComposerSegment>,
    pub quote: Option<ComposerQuoteView>,
    pub link: ComposerLinkView,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerNativePresentationOptions {
    pub placeholder: String,
    pub mentions_enabled: bool,
    pub mention_all_label: String,
    pub enabled: bool,
    pub theme: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerBounds {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ComposerSessionEvent {
    Replace {
        snapshot: ComposerSnapshot,
    },
    Quote {
        context_id: String,
        quote: Option<ComposerQuoteView>,
    },
    Link {
        context_id: String,
        link: ComposerLinkView,
    },
    SendRejected {
        context_id: String,
        reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ComposerHostEvent {
    Geometry {
        context_id: String,
        composer_height_px: i64,
    },
    Interaction {
        context_id: String,
    },
    OpenLinkCard {
        context_id: String,
        url: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        generation_id: Option<String>,
    },
    PickAttachment {
        context_id: String,
        source: String,
    },
    PickContact {
        context_id: String,
    },
    ConfirmPaste {
        context_id: String,
        files: Vec<Value>,
    },
    JumpToQuote {
        context_id: String,
        seq: i64,
    },
    SendRejected {
        context_id: String,
        reason: String,
    },
    AdmitTextSend {
        session_id: Option<String>,
        context_id: String,
        thread_id: i64,
        client_message_id: String,
        canonical_text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        quote_seq: Option<i64>,
    },
    DraftCommitted {
        session_id: Option<String>,
        thread_id: i64,
    },
}

/// Optional platform presenter sink (installed by Android JNI when the native EditText overlay is open).
pub trait NativePresenterSink: Send + Sync {
    fn on_attach(
        &self,
        snapshot: &ComposerSnapshot,
        presentation: Option<&ComposerNativePresentationOptions>,
    );
    fn on_session_event(&self, event: &ComposerSessionEvent);
    fn on_presentation_patch(&self, context_id: &str, patch: &Value);
    fn on_bounds(&self, context_id: &str, bounds: &ComposerBounds);
    fn on_hide(&self, context_id: &str);
    fn read_live_segments(&self, context_id: &str) -> Option<Vec<ComposerSegment>>;
}

#[derive(Clone, Debug)]
struct ThreadTombEvent {
    thread_id: i64,
    seqs: Vec<i64>,
}

static TOMB_BUS: OnceLock<broadcast::Sender<ThreadTombEvent>> = OnceLock::new();

fn tomb_bus() -> &'static broadcast::Sender<ThreadTombEvent> {
    TOMB_BUS.get_or_init(|| {
        let (tx, _) = broadcast::channel(128);
        tx
    })
}

/// Called whenever tombstones are durably committed in SQLite so active composer quotes react immediately.
pub(crate) fn publish_committed_tombs(thread_id: i64, seqs: Vec<i64>) {
    if thread_id > 0 && !seqs.is_empty() {
        let _ = tomb_bus().send(ThreadTombEvent { thread_id, seqs });
    }
}

#[derive(Clone)]
struct RememberedLink {
    url: String,
    generation_id: String,
    expires_at: i64,
    status: String,
    favicon: Option<String>,
}

struct ActiveContext {
    context_id: String,
    thread_id: i64,
    cancel: CancellationToken,
    quote_cancel: CancellationToken,
    segments: Vec<ComposerSegment>,
    quote: Option<ComposerQuoteView>,
    link: ComposerLinkView,
}

#[derive(Default)]
struct InnerState {
    destroyed: bool,
    active: Option<ActiveContext>,
    thread_links: HashMap<i64, RememberedLink>,
    presenter: Option<Arc<dyn NativePresenterSink>>,
}

#[derive(Default)]
pub struct ComposerSessionRuntime {
    inner: Mutex<InnerState>,
}

#[derive(Default)]
struct ComposerRegistry {
    sessions: HashMap<uuid::Uuid, Arc<ComposerSessionRuntime>>,
    // JNI can install the surface before the first IPC attach.
    #[cfg(target_os = "android")]
    surface: Arc<ComposerSessionRuntime>,
}

fn registry() -> &'static Mutex<ComposerRegistry> {
    static REGISTRY: OnceLock<Mutex<ComposerRegistry>> = OnceLock::new();
    REGISTRY.get_or_init(Default::default)
}

#[cfg(target_os = "android")]
fn runtime() -> Arc<ComposerSessionRuntime> {
    registry().lock().unwrap().surface.clone()
}

// Only attach may allocate. A delayed command must never resurrect a closed composer.
fn runtime_for_attach(composer_id: &str) -> Result<Arc<ComposerSessionRuntime>, String> {
    let id = uuid::Uuid::parse_str(composer_id).map_err(|_| "invalid composer id")?;
    let mut registry = registry()
        .lock()
        .map_err(|_| "composer registry poisoned")?;
    #[cfg(target_os = "android")]
    {
        let next = registry.sessions.entry(id).or_default().clone();
        if !Arc::ptr_eq(&next, &registry.surface) {
            // Pane lifetimes outlive their Android input lease. Only move the
            // presenter after the previous context has saved its live buffer.
            let presenter = {
                let mut previous = registry
                    .surface
                    .inner
                    .lock()
                    .map_err(|_| "composer lock poisoned")?;
                if previous.active.is_some() {
                    return Err("native composer surface already owned".into());
                }
                previous.presenter.take()
            };
            next.set_presenter(presenter);
            registry.surface = next.clone();
        }
        Ok(next)
    }
    #[cfg(not(target_os = "android"))]
    Ok(registry.sessions.entry(id).or_default().clone())
}

fn find_runtime(composer_id: &str) -> Option<Arc<ComposerSessionRuntime>> {
    let id = uuid::Uuid::parse_str(composer_id).ok()?;
    registry().lock().ok()?.sessions.get(&id).cloned()
}

#[tauri::command]
pub(crate) fn native_composer_destroy(composer_id: String) {
    let Ok(id) = uuid::Uuid::parse_str(&composer_id) else {
        return;
    };
    let Ok(mut registry) = registry().lock() else {
        return;
    };
    let Some(runtime) = registry.sessions.remove(&id) else {
        return;
    };
    let Ok(mut state) = runtime.inner.lock() else {
        return;
    };
    state.destroyed = true;
    if let Some(ctx) = state.active.take() {
        ctx.cancel.cancel();
    }
    state.thread_links.clear();
    #[cfg(target_os = "android")]
    if Arc::ptr_eq(&runtime, &registry.surface) {
        registry.surface = Arc::default();
        registry.surface.set_presenter(state.presenter.take());
    }
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn detect_first_composer_url(segments: &[ComposerSegment]) -> Option<String> {
    for segment in segments {
        let ComposerSegment::Text { text } = segment else {
            continue;
        };
        for run in split_composer_runs(text) {
            let lower = run.to_ascii_lowercase();
            let pos = match (lower.find("http://"), lower.find("https://")) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            };
            if let Some(idx) = pos {
                return Some(run[idx..].to_owned());
            }
        }
    }
    None
}

fn is_composer_whitespace(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '\u{001c}'..='\u{001f}')
}

fn split_composer_runs(text: &str) -> impl Iterator<Item = &str> {
    text.split(is_composer_whitespace).filter(|s| !s.is_empty())
}

impl ComposerSessionRuntime {
    pub fn set_presenter(&self, presenter: Option<Arc<dyn NativePresenterSink>>) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.presenter = presenter;
        }
    }

    pub fn emit_host_event(&self, app: Option<&tauri::AppHandle>, event: ComposerHostEvent) {
        let context_id = match &event {
            ComposerHostEvent::Geometry { context_id, .. }
            | ComposerHostEvent::Interaction { context_id }
            | ComposerHostEvent::OpenLinkCard { context_id, .. }
            | ComposerHostEvent::PickAttachment { context_id, .. }
            | ComposerHostEvent::PickContact { context_id }
            | ComposerHostEvent::ConfirmPaste { context_id, .. }
            | ComposerHostEvent::JumpToQuote { context_id, .. }
            | ComposerHostEvent::SendRejected { context_id, .. }
            | ComposerHostEvent::AdmitTextSend { context_id, .. } => Some(context_id.as_str()),
            // Detach commits after the active context has already been removed.
            ComposerHostEvent::DraftCommitted { .. } => None,
        };
        if let Some(handle) = app.filter(|_| self.can_publish(context_id)) {
            let _ = handle.emit("native-composer-host", &event);
        }
    }

    fn can_publish(&self, context_id: Option<&str>) -> bool {
        self.inner.lock().is_ok_and(|state| {
            !state.destroyed
                && context_id.is_none_or(|id| {
                    state
                        .active
                        .as_ref()
                        .is_some_and(|ctx| ctx.context_id == id && !ctx.cancel.is_cancelled())
                })
        })
    }

    fn emit_session_event(&self, app: Option<&tauri::AppHandle>, event: ComposerSessionEvent) {
        let id = match &event {
            ComposerSessionEvent::Replace { snapshot } => &snapshot.context_id,
            ComposerSessionEvent::Quote { context_id, .. }
            | ComposerSessionEvent::Link { context_id, .. }
            | ComposerSessionEvent::SendRejected { context_id, .. } => context_id,
        };
        if !self.can_publish(Some(id)) {
            return;
        }
        let presenter = self.inner.lock().ok().and_then(|g| g.presenter.clone());
        if let Some(sink) = presenter {
            sink.on_session_event(&event);
        }
        if let Some(handle) = app {
            let _ = handle.emit("native-composer-session", &event);
        }
    }

    pub(crate) async fn attach(
        self: &Arc<Self>,
        app: Option<tauri::AppHandle>,
        proxy: &ServerSessionState,
        context_id: String,
        thread_id: i64,
        presentation: Option<ComposerNativePresentationOptions>,
    ) -> Result<ComposerSnapshot, String> {
        if context_id.trim().is_empty() || thread_id <= 0 {
            return Err("invalid composer attach parameters".into());
        }

        // Detach any distinct active context first through the single save exit.
        let previous_id = {
            let guard = self.inner.lock().map_err(|_| "composer lock poisoned")?;
            guard
                .active
                .as_ref()
                .filter(|ctx| ctx.context_id != context_id)
                .map(|ctx| ctx.context_id.clone())
        };
        if let Some(prev_ctx) = previous_id {
            let _ = self.detach(app.clone(), &prev_ctx, None).await;
        }

        let work = crate::native_db::capture_database_work()?;
        let stored = crate::native_db::spawn_owned_database(Ok(work.clone()), move |conn| {
            let drafts = crate::native_db::account_state::read_composer_drafts(conn)?;
            Ok(drafts.into_iter().find(|d| d.thread_id == thread_id))
        })
        .await
        .map_err(|e| format!("join composer draft read: {e}"))??;

        let segments = stored
            .as_ref()
            .filter(|d| !d.text.is_empty())
            .map(|d| parse_composer_segments(&d.text))
            .unwrap_or_default();
        let quote_seq = stored
            .as_ref()
            .and_then(|d| d.quote.as_ref())
            .map(|q| q.seq)
            .filter(|seq| *seq > 0);

        let now = now_millis();
        work.assert_current().map_err(|e| e.to_string())?;
        let cancel = work.cancellation().child_token();
        let quote_cancel = cancel.child_token();

        let (snapshot, presenter) = {
            let mut guard = self.inner.lock().map_err(|_| "composer lock poisoned")?;
            if guard.destroyed || cancel.is_cancelled() {
                return Err("composer attach cancelled".into());
            }
            if let Some(old) = guard.active.take() {
                old.quote_cancel.cancel();
                old.cancel.cancel();
            }

            let candidate_url = detect_first_composer_url(&segments);
            let link = match candidate_url {
                None => {
                    guard.thread_links.remove(&thread_id);
                    ComposerLinkView::idle()
                }
                Some(url) => match guard.thread_links.get(&thread_id) {
                    Some(rem) if rem.url == url && rem.expires_at > now => ComposerLinkView {
                        url: Some(url),
                        status: rem.status.clone(),
                        generation_id: Some(rem.generation_id.clone()),
                        expires_at: Some(rem.expires_at),
                        favicon: rem.favicon.clone(),
                        triggered: true,
                    },
                    _ => {
                        guard.thread_links.remove(&thread_id);
                        ComposerLinkView {
                            url: Some(url),
                            status: "idle".into(),
                            generation_id: None,
                            expires_at: None,
                            favicon: None,
                            triggered: false,
                        }
                    }
                },
            };

            let quote = quote_seq.map(|seq| ComposerQuoteView::Loading { seq });
            let snapshot = ComposerSnapshot {
                context_id: context_id.clone(),
                thread_id,
                segments: segments.clone(),
                quote: quote.clone(),
                link: link.clone(),
            };
            guard.active = Some(ActiveContext {
                context_id: context_id.clone(),
                thread_id,
                cancel,
                quote_cancel: quote_cancel.clone(),
                segments,
                quote,
                link,
            });
            (snapshot, guard.presenter.clone())
        };

        if !self.can_publish(Some(&context_id)) {
            return Err("composer attach cancelled".into());
        }
        if let Some(sink) = presenter {
            sink.on_attach(&snapshot, presentation.as_ref());
        }
        if !self.can_publish(Some(&context_id)) {
            return Err("composer attach cancelled".into());
        }
        if let Some(ref handle) = app {
            let _ = handle.emit(
                "native-composer-session",
                &ComposerSessionEvent::Replace {
                    snapshot: snapshot.clone(),
                },
            );
        }

        if let Some(seq) = quote_seq {
            if let Ok(intent) = FeedIntent::capture(proxy) {
                self.spawn_quote_resolution(app, intent, context_id, thread_id, seq, quote_cancel);
            }
        }

        Ok(snapshot)
    }

    pub fn update_presentation(&self, context_id: &str, patch: &Value) {
        let presenter = {
            let Ok(guard) = self.inner.lock() else {
                return;
            };
            if guard
                .active
                .as_ref()
                .is_none_or(|ctx| ctx.context_id != context_id)
            {
                return;
            }
            guard.presenter.clone()
        };
        if let Some(sink) = presenter {
            sink.on_presentation_patch(context_id, patch);
        }
    }

    pub fn set_bounds(&self, context_id: &str, bounds: &ComposerBounds) {
        let presenter = {
            let Ok(guard) = self.inner.lock() else {
                return;
            };
            if guard
                .active
                .as_ref()
                .is_none_or(|ctx| ctx.context_id != context_id)
            {
                return;
            }
            guard.presenter.clone()
        };
        if let Some(sink) = presenter {
            sink.on_bounds(context_id, bounds);
        }
    }

    pub fn hide_surface(&self, context_id: &str) {
        if !self.can_publish(Some(context_id)) {
            return;
        }
        let presenter = self.inner.lock().ok().and_then(|g| g.presenter.clone());
        if let Some(sink) = presenter {
            sink.on_hide(context_id);
        }
    }

    pub fn set_detected_link(
        &self,
        app: Option<&tauri::AppHandle>,
        context_id: &str,
        url: Option<String>,
    ) {
        let normalized = url.map(|u| u.trim().to_owned()).filter(|u| !u.is_empty());
        let event = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let Some(active) = guard.active.as_mut() else {
                return;
            };
            if active.context_id != context_id || active.link.url == normalized {
                return;
            }
            let thread_id = active.thread_id;
            active.link = match normalized {
                Some(u) => ComposerLinkView {
                    url: Some(u),
                    status: "idle".into(),
                    generation_id: None,
                    expires_at: None,
                    favicon: None,
                    triggered: false,
                },
                None => ComposerLinkView::idle(),
            };
            let next_link = active.link.clone();
            guard.thread_links.remove(&thread_id);
            ComposerSessionEvent::Link {
                context_id: context_id.to_owned(),
                link: next_link,
            }
        };
        self.emit_session_event(app, event);
    }

    pub fn open_link_card(
        &self,
        app: Option<&tauri::AppHandle>,
        context_id: &str,
        segments: Vec<ComposerSegment>,
    ) {
        let host_event = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let Some(ctx) = guard.active.as_mut() else {
                return;
            };
            if ctx.context_id != context_id {
                return;
            }
            ctx.segments = normalize_composer_segments(&segments);
            let url = ctx
                .link
                .url
                .clone()
                .or_else(|| detect_first_composer_url(&ctx.segments));
            let Some(url) = url else {
                return;
            };
            if ctx.link.url.is_none() {
                ctx.link.url = Some(url.clone());
            }
            let text =
                composer_canonical_to_display_text(&serialize_composer_segments(&ctx.segments));
            ComposerHostEvent::OpenLinkCard {
                context_id: context_id.to_owned(),
                url,
                text,
                generation_id: ctx.link.generation_id.clone(),
            }
        };
        self.emit_host_event(app, host_event);
    }

    pub fn retry_link_card(
        &self,
        app: Option<&tauri::AppHandle>,
        context_id: &str,
        segments: Vec<ComposerSegment>,
    ) {
        {
            if let Ok(mut guard) = self.inner.lock() {
                if let Some(ctx) = guard.active.as_mut().filter(|c| c.context_id == context_id) {
                    let thread_id = ctx.thread_id;
                    ctx.link.generation_id = None;
                    ctx.link.status = "idle".into();
                    guard.thread_links.remove(&thread_id);
                }
            }
        }
        self.open_link_card(app, context_id, segments);
    }

    pub fn record_link_generation(
        &self,
        app: Option<&tauri::AppHandle>,
        context_id: &str,
        url: String,
        generation_id: String,
        expires_at: i64,
        status: String,
        favicon: Option<String>,
    ) {
        let event = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let Some(active) = guard.active.as_mut() else {
                return;
            };
            if active.context_id != context_id || active.link.url.as_deref() != Some(url.as_str()) {
                return;
            }
            let thread_id = active.thread_id;
            active.link = ComposerLinkView {
                url: Some(url.clone()),
                status: status.clone(),
                generation_id: Some(generation_id.clone()),
                expires_at: Some(expires_at),
                favicon: favicon.clone(),
                triggered: true,
            };
            let next_link = active.link.clone();
            guard.thread_links.insert(
                thread_id,
                RememberedLink {
                    url,
                    generation_id,
                    expires_at,
                    status,
                    favicon,
                },
            );
            ComposerSessionEvent::Link {
                context_id: context_id.to_owned(),
                link: next_link,
            }
        };
        self.emit_session_event(app, event);
    }

    pub async fn complete_link_send(
        &self,
        app: Option<tauri::AppHandle>,
        context_id: &str,
    ) -> Result<bool, String> {
        let (thread_id, snapshot) = {
            let mut guard = self.inner.lock().map_err(|_| "composer lock poisoned")?;
            let Some(active) = guard.active.as_mut() else {
                return Ok(false);
            };
            if active.context_id != context_id {
                return Ok(false);
            }
            let thread_id = active.thread_id;
            active.quote_cancel.cancel();
            active.quote_cancel = active.cancel.child_token();
            active.segments.clear();
            active.quote = None;
            active.link = ComposerLinkView::idle();
            let snapshot = ComposerSnapshot {
                context_id: active.context_id.clone(),
                thread_id,
                segments: Vec::new(),
                quote: None,
                link: ComposerLinkView::idle(),
            };
            guard.thread_links.remove(&thread_id);
            (thread_id, snapshot)
        };

        self.emit_session_event(app.as_ref(), ComposerSessionEvent::Replace { snapshot });

        let work = crate::native_db::capture_database_work()?;
        let session_id = Some(work.owner().id().to_string());
        let changed = crate::native_db::spawn_owned_database(Ok(work), move |conn| {
            upsert_or_remove_composer_draft(conn, thread_id, None)
        })
        .await
        .map_err(|e| format!("join composer clear: {e}"))??;
        if changed {
            self.emit_host_event(
                app.as_ref(),
                ComposerHostEvent::DraftCommitted {
                    session_id,
                    thread_id,
                },
            );
        }
        Ok(true)
    }

    pub(crate) fn set_quote(
        self: &Arc<Self>,
        app: Option<tauri::AppHandle>,
        proxy: &ServerSessionState,
        context_id: &str,
        seq: i64,
    ) {
        if seq <= 0 {
            return;
        }
        let (thread_id, quote_cancel, event) = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let Some(ctx) = guard.active.as_mut() else {
                return;
            };
            if ctx.context_id != context_id {
                return;
            }
            ctx.quote_cancel.cancel();
            ctx.quote_cancel = ctx.cancel.child_token();
            let quote = ComposerQuoteView::Loading { seq };
            ctx.quote = Some(quote.clone());
            (
                ctx.thread_id,
                ctx.quote_cancel.clone(),
                ComposerSessionEvent::Quote {
                    context_id: context_id.to_owned(),
                    quote: Some(quote),
                },
            )
        };
        self.emit_session_event(app.as_ref(), event);
        if let Ok(intent) = FeedIntent::capture(proxy) {
            self.spawn_quote_resolution(
                app,
                intent,
                context_id.to_owned(),
                thread_id,
                seq,
                quote_cancel,
            );
        }
    }

    pub fn clear_quote(&self, app: Option<&tauri::AppHandle>, context_id: &str) {
        let event = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let Some(ctx) = guard.active.as_mut() else {
                return;
            };
            if ctx.context_id != context_id || ctx.quote.is_none() {
                return;
            }
            ctx.quote_cancel.cancel();
            ctx.quote_cancel = ctx.cancel.child_token();
            ctx.quote = None;
            ComposerSessionEvent::Quote {
                context_id: context_id.to_owned(),
                quote: None,
            }
        };
        self.emit_session_event(app, event);
    }

    pub fn activate_quote(&self, app: Option<&tauri::AppHandle>, context_id: &str) {
        let seq = {
            let Ok(guard) = self.inner.lock() else {
                return;
            };
            guard
                .active
                .as_ref()
                .filter(|ctx| ctx.context_id == context_id)
                .and_then(|ctx| ctx.quote.as_ref().map(ComposerQuoteView::seq))
        };
        if let Some(seq) = seq {
            self.emit_host_event(
                app,
                ComposerHostEvent::JumpToQuote {
                    context_id: context_id.to_owned(),
                    seq,
                },
            );
        }
    }

    pub fn append_text(&self, app: Option<&tauri::AppHandle>, context_id: &str, text: &str) {
        if text.is_empty() {
            return;
        }
        let normalized = text.replace("\r\n", "\n");
        if !self.can_publish(Some(context_id)) {
            return;
        }
        let presenter = self.inner.lock().ok().and_then(|g| g.presenter.clone());
        let live = presenter.and_then(|sink| sink.read_live_segments(context_id));
        let snapshot = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let Some(ctx) = guard.active.as_mut() else {
                return;
            };
            if ctx.context_id != context_id {
                return;
            }
            if let Some(live) = live {
                ctx.segments = normalize_composer_segments(&live);
            }
            if ctx.segments.is_empty() {
                ctx.segments
                    .push(ComposerSegment::Text { text: normalized });
            } else {
                ctx.segments.push(ComposerSegment::Text {
                    text: format!("\n{normalized}"),
                });
            }
            ctx.segments = normalize_composer_segments(&ctx.segments);
            ComposerSnapshot {
                context_id: ctx.context_id.clone(),
                thread_id: ctx.thread_id,
                segments: ctx.segments.clone(),
                quote: ctx.quote.clone(),
                link: ctx.link.clone(),
            }
        };
        self.emit_session_event(app, ComposerSessionEvent::Replace { snapshot });
    }

    pub async fn send(
        &self,
        app: Option<tauri::AppHandle>,
        context_id: &str,
        segments: Vec<ComposerSegment>,
    ) -> Result<String, String> {
        enum Outcome {
            Empty,
            Rejected,
            Admit {
                thread_id: i64,
                canonical_text: String,
                quote_seq: Option<i64>,
                snapshot: ComposerSnapshot,
            },
        }

        let outcome = {
            let mut guard = self.inner.lock().map_err(|_| "composer lock poisoned")?;
            let Some(active) = guard.active.as_mut() else {
                return Ok("empty".into());
            };
            if active.context_id != context_id {
                return Ok("empty".into());
            }
            active.segments = normalize_composer_segments(&segments);
            let trimmed = trim_composer_segments(&active.segments);
            if trimmed.is_empty() {
                Outcome::Empty
            } else if active
                .quote
                .as_ref()
                .is_some_and(ComposerQuoteView::is_missing)
            {
                Outcome::Rejected
            } else {
                let canonical_text = serialize_composer_segments(&trimmed);
                let quote_seq = active.quote.as_ref().map(ComposerQuoteView::seq);
                let thread_id = active.thread_id;

                active.quote_cancel.cancel();
                active.quote_cancel = active.cancel.child_token();
                active.segments.clear();
                active.quote = None;
                active.link = ComposerLinkView::idle();
                let snapshot = ComposerSnapshot {
                    context_id: active.context_id.clone(),
                    thread_id,
                    segments: Vec::new(),
                    quote: None,
                    link: ComposerLinkView::idle(),
                };
                guard.thread_links.remove(&thread_id);
                Outcome::Admit {
                    thread_id,
                    canonical_text,
                    quote_seq,
                    snapshot,
                }
            }
        };

        match outcome {
            Outcome::Empty => Ok("empty".into()),
            Outcome::Rejected => {
                let reason = "quote-missing".to_owned();
                self.emit_session_event(
                    app.as_ref(),
                    ComposerSessionEvent::SendRejected {
                        context_id: context_id.to_owned(),
                        reason: reason.clone(),
                    },
                );
                self.emit_host_event(
                    app.as_ref(),
                    ComposerHostEvent::SendRejected {
                        context_id: context_id.to_owned(),
                        reason,
                    },
                );
                Ok("rejected".into())
            }
            Outcome::Admit {
                thread_id,
                canonical_text,
                quote_seq,
                snapshot,
            } => {
                let work = crate::native_db::capture_database_work()?;
                let session_id = Some(work.owner().id().to_string());
                let client_message_id = uuid::Uuid::new_v4().to_string();

                self.emit_session_event(app.as_ref(), ComposerSessionEvent::Replace { snapshot });

                self.emit_host_event(
                    app.as_ref(),
                    ComposerHostEvent::AdmitTextSend {
                        session_id: session_id.clone(),
                        context_id: context_id.to_owned(),
                        thread_id,
                        client_message_id,
                        canonical_text,
                        quote_seq,
                    },
                );

                if let Ok(changed) = crate::native_db::spawn_owned_database(Ok(work), move |conn| {
                    upsert_or_remove_composer_draft(conn, thread_id, None)
                })
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r)
                {
                    if changed {
                        self.emit_host_event(
                            app.as_ref(),
                            ComposerHostEvent::DraftCommitted {
                                session_id,
                                thread_id,
                            },
                        );
                    }
                }
                Ok("sent".into())
            }
        }
    }

    pub async fn detach(
        &self,
        app: Option<tauri::AppHandle>,
        context_id: &str,
        segments: Option<Vec<ComposerSegment>>,
    ) -> Result<bool, String> {
        let extracted = {
            let mut guard = self.inner.lock().map_err(|_| "composer lock poisoned")?;
            if guard
                .active
                .as_ref()
                .is_none_or(|ctx| ctx.context_id != context_id)
            {
                return Ok(false);
            }
            let presenter = guard.presenter.clone();
            let ctx = guard.active.take().unwrap();
            drop(guard);
            if ctx.cancel.is_cancelled() {
                return Ok(false);
            }
            ctx.quote_cancel.cancel();
            ctx.cancel.cancel();

            let final_segments = match segments {
                Some(explicit) => normalize_composer_segments(&explicit),
                None => presenter
                    .and_then(|sink| sink.read_live_segments(context_id))
                    .map(|live| normalize_composer_segments(&live))
                    .unwrap_or(ctx.segments),
            };
            let canonical = serialize_composer_segments(&final_segments);
            let quote = ctx
                .quote
                .map(|q| AccountComposerDraftQuote { seq: q.seq() });
            (
                ctx.thread_id,
                AccountComposerDraft {
                    thread_id: ctx.thread_id,
                    text: canonical,
                    quote,
                    updated_at: now_millis(),
                },
            )
        };

        let (thread_id, draft) = extracted;
        let Ok(work) = crate::native_db::capture_database_work() else {
            return Ok(false);
        };
        let session_id = Some(work.owner().id().to_string());
        let changed = crate::native_db::spawn_owned_database(Ok(work), move |conn| {
            upsert_or_remove_composer_draft(conn, thread_id, Some(draft))
        })
        .await
        .map_err(|e| format!("join composer detach save: {e}"))??;

        if changed {
            self.emit_host_event(
                app.as_ref(),
                ComposerHostEvent::DraftCommitted {
                    session_id,
                    thread_id,
                },
            );
        }
        Ok(changed)
    }

    fn spawn_quote_resolution(
        self: &Arc<Self>,
        app: Option<tauri::AppHandle>,
        intent: FeedIntent,
        context_id: String,
        thread_id: i64,
        seq: i64,
        quote_cancel: CancellationToken,
    ) {
        // 1. Subscribe to thread-filtered tombstones BEFORE any database read.
        let mut tomb_rx = tomb_bus().subscribe();
        let runtime_tomb = self.clone();
        let app_tomb = app.clone();
        let ctx_tomb = context_id.clone();
        let cancel_tomb = quote_cancel.clone();
        let login_cancel = intent.work.cancellation();

        tauri::async_runtime::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    _ = cancel_tomb.cancelled() => break,
                    _ = login_cancel.cancelled() => break,
                    recv = tomb_rx.recv() => {
                        match recv {
                            Ok(event) if event.thread_id == thread_id && event.seqs.contains(&seq) => {
                                runtime_tomb.apply_quote_view(
                                    app_tomb.as_ref(),
                                    &ctx_tomb,
                                    seq,
                                    ComposerQuoteView::Missing { seq },
                                    true,
                                );
                                break;
                            }
                            Ok(_) => {}
                            Err(broadcast::error::RecvError::Lagged(_)) => {}
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                }
            }
        });

        // 2. Read local target, falling back to /api/v1/message/quote-chain (take: 1) and re-read.
        let runtime_read = self.clone();
        tauri::async_runtime::spawn(async move {
            let work_cancel = intent.work.cancellation();
            tokio::select! {
                biased;
                _ = quote_cancel.cancelled() => {}
                _ = work_cancel.cancelled() => {}
                res = resolve_quote_outcome(intent, thread_id, seq) => {
                    if let Ok(Some(view)) = res {
                        runtime_read.apply_quote_view(app.as_ref(), &context_id, seq, view, false);
                    }
                }
            }
        });
    }

    fn apply_quote_view(
        &self,
        app: Option<&tauri::AppHandle>,
        context_id: &str,
        seq: i64,
        next: ComposerQuoteView,
        from_tomb: bool,
    ) {
        let event = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let Some(ctx) = guard.active.as_mut() else {
                return;
            };
            if ctx.context_id != context_id {
                return;
            }
            let Some(ref current) = ctx.quote else {
                return;
            };
            if current.seq() != seq {
                return;
            }
            // Terminal tomb protection: never overwrite a missing quote with a late read.
            if current.is_missing() && !from_tomb {
                return;
            }
            if *current == next {
                return;
            }
            ctx.quote = Some(next.clone());
            ComposerSessionEvent::Quote {
                context_id: context_id.to_owned(),
                quote: Some(next),
            }
        };
        self.emit_session_event(app, event);
    }
}

async fn resolve_quote_outcome(
    mut intent: FeedIntent,
    thread_id: i64,
    seq: i64,
) -> Result<Option<ComposerQuoteView>, String> {
    let slot = intent
        .db(move |conn| read_quote_target(conn, thread_id, &HistoryAnchor::Local { seq }))
        .await?;

    let resolved = match slot {
        Some(existing) => Some(existing),
        None => {
            fetch_and_commit_server_quote(&mut intent, thread_id, seq).await?;
            intent
                .db(move |conn| read_quote_target(conn, thread_id, &HistoryAnchor::Local { seq }))
                .await?
        }
    };

    Ok(resolved.and_then(|val| slot_to_quote_view(seq, &val)))
}

fn slot_to_quote_view(seq: i64, slot: &Value) -> Option<ComposerQuoteView> {
    match slot.get("kind").and_then(Value::as_str) {
        Some("missing") => Some(ComposerQuoteView::Missing { seq }),
        Some("message") => {
            let msg = slot.get("message")?;
            if msg.get("isDeleted").and_then(Value::as_bool) == Some(true)
                || msg.get("contentType").and_then(Value::as_str) == Some("TOMB")
            {
                return Some(ComposerQuoteView::Missing { seq });
            }
            let content_type = msg.get("contentType").and_then(Value::as_str).unwrap_or("");
            let content = msg.get("content").and_then(Value::as_str).unwrap_or("");
            Some(ComposerQuoteView::Ready {
                seq,
                preview: derive_composer_quote_preview(content_type, content),
            })
        }
        _ => None,
    }
}

async fn fetch_and_commit_server_quote(
    intent: &mut FeedIntent,
    thread_id: i64,
    seq: i64,
) -> Result<(), String> {
    let body = serde_json::to_vec(&json!({
        "threadId": thread_id,
        "target": { "kind": "local", "seq": seq },
        "take": 1,
    }))
    .map_err(|e| e.to_string())?;
    let response = intent
        .post_query("/api/v1/message/quote-chain".into(), body)
        .await?;
    if !(200..300).contains(&response.status) {
        return Err(format!("quote chain HTTP {}", response.status));
    }
    let envelope: Value =
        serde_json::from_str(&response.body).map_err(|e| format!("decode quote chain: {e}"))?;
    if envelope.get("code").and_then(Value::as_i64) != Some(0) {
        return Err("quote chain business error".into());
    }
    let items = envelope
        .get("data")
        .and_then(|d| d.get("items"))
        .and_then(Value::as_array)
        .ok_or("missing quote chain items")?;
    let Some(first) = items.first() else {
        return Ok(());
    };

    let mut rows = Vec::new();
    let mut missing = false;
    match first.get("kind").and_then(Value::as_str) {
        Some("message") => {
            if let Some(msg) = first.get("message") {
                if msg.get("threadId").and_then(Value::as_i64) == Some(thread_id)
                    && msg.get("seq").and_then(Value::as_i64) == Some(seq)
                {
                    rows.push(msg.clone());
                }
            }
        }
        Some("missing") => missing = true,
        _ => {}
    }

    if rows.is_empty() && !missing {
        return Ok(());
    }

    let work = intent.work.clone();
    crate::native_db::spawn_owned_database(Ok(work.clone()), move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("begin quote commit: {e}"))?;
        let evidence = if missing {
            Some(QuoteEvidence::missing_local(thread_id, seq))
        } else {
            None
        };
        put_cached_messages(&tx, rows, evidence)?;
        work.assert_current().map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| format!("commit quote row: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("join quote commit: {e}"))??;
    Ok(())
}

// ── Tauri IPC commands ───────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub(crate) async fn native_composer_attach(
    composer_id: String,
    app: tauri::AppHandle,
    proxy: tauri::State<'_, ServerSessionState>,
    context_id: String,
    thread_id: i64,
    presentation: Option<ComposerNativePresentationOptions>,
) -> Result<ComposerSnapshot, String> {
    runtime_for_attach(&composer_id)?
        .attach(Some(app), &proxy, context_id, thread_id, presentation)
        .await
}

#[tauri::command]
pub(crate) fn native_composer_update_presentation(
    composer_id: String,
    context_id: String,
    patch: Value,
) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.update_presentation(&context_id, &patch);
}

#[tauri::command]
pub(crate) fn native_composer_set_bounds(
    composer_id: String,
    context_id: String,
    bounds: ComposerBounds,
) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.set_bounds(&context_id, &bounds);
}

#[tauri::command]
pub(crate) fn native_composer_hide_surface(composer_id: String, context_id: String) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.hide_surface(&context_id);
}

#[tauri::command]
pub(crate) fn native_composer_set_detected_link(
    composer_id: String,
    app: tauri::AppHandle,
    context_id: String,
    url: Option<String>,
) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.set_detected_link(Some(&app), &context_id, url);
}

#[tauri::command]
pub(crate) fn native_composer_open_link_card(
    composer_id: String,
    app: tauri::AppHandle,
    context_id: String,
    segments: Vec<ComposerSegment>,
) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.open_link_card(Some(&app), &context_id, segments);
}

#[tauri::command]
pub(crate) fn native_composer_retry_link_card(
    composer_id: String,
    app: tauri::AppHandle,
    context_id: String,
    segments: Vec<ComposerSegment>,
) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.retry_link_card(Some(&app), &context_id, segments);
}

#[tauri::command]
pub(crate) fn native_composer_record_link_generation(
    composer_id: String,
    app: tauri::AppHandle,
    context_id: String,
    url: String,
    generation_id: String,
    expires_at: i64,
    status: String,
    favicon: Option<String>,
) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.record_link_generation(
        Some(&app),
        &context_id,
        url,
        generation_id,
        expires_at,
        status,
        favicon,
    );
}

#[tauri::command]
pub(crate) async fn native_composer_complete_link_send(
    composer_id: String,
    app: tauri::AppHandle,
    context_id: String,
) -> Result<bool, String> {
    let Some(runtime) = find_runtime(&composer_id) else {
        return Ok(false);
    };
    runtime.complete_link_send(Some(app), &context_id).await
}

#[tauri::command]
pub(crate) fn native_composer_set_quote(
    composer_id: String,
    app: tauri::AppHandle,
    proxy: tauri::State<'_, ServerSessionState>,
    context_id: String,
    seq: i64,
) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.set_quote(Some(app), &proxy, &context_id, seq);
}

#[tauri::command]
pub(crate) fn native_composer_clear_quote(
    composer_id: String,
    app: tauri::AppHandle,
    context_id: String,
) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.clear_quote(Some(&app), &context_id);
}

#[tauri::command]
pub(crate) fn native_composer_activate_quote(
    composer_id: String,
    app: tauri::AppHandle,
    context_id: String,
) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.activate_quote(Some(&app), &context_id);
}

#[tauri::command]
pub(crate) fn native_composer_append_text(
    composer_id: String,
    app: tauri::AppHandle,
    context_id: String,
    text: String,
) {
    let Some(runtime) = find_runtime(&composer_id) else {
        return;
    };
    runtime.append_text(Some(&app), &context_id, &text);
}

#[tauri::command]
pub(crate) async fn native_composer_send(
    composer_id: String,
    app: tauri::AppHandle,
    context_id: String,
    segments: Vec<ComposerSegment>,
) -> Result<String, String> {
    let Some(runtime) = find_runtime(&composer_id) else {
        return Ok("empty".into());
    };
    runtime.send(Some(app), &context_id, segments).await
}

#[tauri::command]
pub(crate) async fn native_composer_detach(
    composer_id: String,
    app: tauri::AppHandle,
    context_id: String,
    segments: Option<Vec<ComposerSegment>>,
) -> Result<bool, String> {
    let Some(runtime) = find_runtime(&composer_id) else {
        return Ok(false);
    };
    runtime.detach(Some(app), &context_id, segments).await
}

#[cfg(target_os = "android")]
mod android;

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;

    fn activate(id: &str, context: &str) -> Arc<ComposerSessionRuntime> {
        let runtime = runtime_for_attach(id).unwrap();
        let cancel = CancellationToken::new();
        runtime.inner.lock().unwrap().active = Some(ActiveContext {
            context_id: context.into(),
            thread_id: 7,
            quote_cancel: cancel.child_token(),
            cancel,
            segments: Vec::new(),
            quote: None,
            link: ComposerLinkView::idle(),
        });
        runtime
    }

    #[test]
    fn same_thread_composers_are_independent_and_check_context() {
        let a = uuid::Uuid::new_v4().to_string();
        let b = uuid::Uuid::new_v4().to_string();
        let first = activate(&a, "first");
        let second = activate(&b, "second");
        assert!(Arc::ptr_eq(&first, &runtime_for_attach(&a).unwrap()));
        find_runtime(&b)
            .unwrap()
            .append_text(None, "first", "wrong");
        find_runtime(&a)
            .unwrap()
            .append_text(None, "first", "right");
        assert!(second
            .inner
            .lock()
            .unwrap()
            .active
            .as_ref()
            .unwrap()
            .segments
            .is_empty());
        assert_eq!(
            first
                .inner
                .lock()
                .unwrap()
                .active
                .as_ref()
                .unwrap()
                .segments,
            parse_composer_segments("right")
        );
        native_composer_destroy(a);
        assert!(second.can_publish(Some("second")));
        native_composer_destroy(b);
    }

    #[test]
    fn destroy_cancels_quotes_and_fences_retained_handles() {
        assert!(runtime_for_attach("invalid").is_err());
        let id = uuid::Uuid::new_v4().to_string();
        let old = activate(&id, "old");
        let quote = old
            .inner
            .lock()
            .unwrap()
            .active
            .as_ref()
            .unwrap()
            .quote_cancel
            .clone();
        native_composer_destroy(id.clone());
        native_composer_destroy(id.clone());
        assert!(find_runtime(&id).is_none());
        assert!(quote.is_cancelled());
        let new = activate(&id, "new");
        assert!(!old.can_publish(None));
        assert!(!old.can_publish(Some("old")));
        assert!(!new.can_publish(Some("old")));
        assert!(new.can_publish(Some("new")));
        native_composer_destroy(id);
    }
}
