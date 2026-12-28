use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::FutureExt;
use log::warn;
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::ServerSessionState;

#[cfg(test)]
use crate::http_stream::{ReceiveDeadline, IDLE_TIMEOUT as SSE_IDLE_TIMEOUT};
const SSE_HEARTBEAT_EVENT: &str = "heartbeat";


#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum ConnectionState {
    Connecting,
    Open,
    Reconnecting,
    Closed,
    Disconnected,
}

#[derive(Clone, serde::Serialize)]
struct SseEventPayload {
    event: String,
    status: i64,             // always 0 (parity with the worker + native transports)
    message: String,         // always "new message" (parity)
    data: serde_json::Value, // Null when the frame carried no `data:`
}

/// One parsed SSE frame: the `event:` name + the joined `data:` lines as parsed JSON (Null when empty).
pub(crate) struct ParsedFrame {
    pub(crate) event: String,
    pub(crate) data: serde_json::Value,
}

/// Why one stream attempt ended → tells the supervisor loop whether to reconnect (back off + retry) or
/// stop (force-logout / cancelled).
#[derive(Debug, PartialEq, Eq)]
enum StreamOutcome {
    ForcedReconnect, // explicit control: reopen immediately, without failure backoff
    StreamClosed,    // server ended the stream cleanly → reconnect
    Cancelled,       // host stop / logout → exit the loop
    ForceLogout(Option<String>), // 401 or a `FORCE_LOGOUT` frame → exit (no retry, no 401-loop)
    Err,             // network / non-2xx → reconnect
}

fn conn_state_str(s: ConnectionState) -> &'static str {
    match s {
        ConnectionState::Connecting => "connecting",
        ConnectionState::Open => "open",
        ConnectionState::Reconnecting => "reconnecting",
        ConnectionState::Closed => "closed",
        ConnectionState::Disconnected => "disconnected",
    }
}

fn emit_state(
    app: &Arc<crate::realtime::Run>,
    state: &Arc<Mutex<ConnectionState>>,
    s: ConnectionState,
) {
    if let Ok(mut g) = state.lock() {
        *g = s;
    }
    app.set_state(conn_state_str(s));
}

fn control_wake_outcome(offline: &AtomicBool, force: &AtomicBool) -> Option<StreamOutcome> {
    if offline.load(Ordering::Acquire) {
        return Some(StreamOutcome::StreamClosed);
    }
    force
        .swap(false, Ordering::AcqRel)
        .then_some(StreamOutcome::ForcedReconnect)
}

fn receipt_body_accepted(body: &serde_json::Value) -> bool {
    body.get("code").and_then(serde_json::Value::as_i64) == Some(0)
}

async fn receipt_accepted(response: Result<reqwest::Response, reqwest::Error>) -> bool {
    let Ok(response) = response else {
        return false;
    };
    if !response.status().is_success() {
        return false;
    }
    response
        .json::<serde_json::Value>()
        .await
        .is_ok_and(|body| receipt_body_accepted(&body))
}

#[cfg(test)]
mod receipt_tests {
    #[test]
    fn explicit_force_is_not_a_failure_and_does_not_override_offline() {
        use super::*;
        let offline = AtomicBool::new(false);
        let force = AtomicBool::new(true);
        assert_eq!(
            control_wake_outcome(&offline, &force),
            Some(StreamOutcome::ForcedReconnect)
        );
        assert_eq!(control_wake_outcome(&offline, &force), None);
        offline.store(true, Ordering::Release);
        force.store(true, Ordering::Release);
        assert_eq!(
            control_wake_outcome(&offline, &force),
            Some(StreamOutcome::StreamClosed)
        );
        assert!(force.load(Ordering::Acquire));
    }
    #[test]
    fn only_business_success_acknowledges_a_receipt() {
        assert!(super::receipt_body_accepted(
            &serde_json::json!({"code":0,"data":null})
        ));
        for body in [
            serde_json::json!({"code":10000}),
            serde_json::json!({"code":"0"}),
            serde_json::json!({}),
            serde_json::Value::Null,
        ] {
            assert!(!super::receipt_body_accepted(&body));
        }
    }
}

pub(crate) async fn run_loop(app: Arc<crate::realtime::Run>, proxy: ServerSessionState) {
    if wait_for_identity(&app, &proxy).await {
        if let Some(login_cancel) = app.login_cancellation() {
            tokio::select! { biased;
                _ = app.cancel.cancelled() => {},
                _ = login_cancel.cancelled() => {},
                _ = sse_supervisor_loop(
                    app.clone(), proxy, app.cancel.clone(),
                    Arc::new(Mutex::new(ConnectionState::Closed)),
                    app.wake.clone(), app.offline.clone(), app.hello.clone(),
                ) => {},
            }
        }
    }
    // Cover early identity/bootstrap failures as well as normal terminal stream outcomes.
    app.set_state("closed");
    app.cancel.cancel();
}

async fn wait_for_identity(app: &Arc<crate::realtime::Run>, proxy: &ServerSessionState) -> bool {
    // An unbound OS worker may await its first admitted login. Once bound it can never adopt another.
    loop {
        let notified = proxy.token_notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if !app.active() {
            return false;
        }
        if app.bind_identity() {
            return true;
        }
        if !app.active() {
            return false;
        }
        let login_cancel = app.login_cancellation().unwrap_or_default();
        tokio::select! { biased;
            _ = app.cancel.cancelled() => return false,
            _ = login_cancel.cancelled() => return false,
            _ = &mut notified => {},
        }
    }
}

async fn sse_supervisor_loop(
    app: Arc<crate::realtime::Run>,
    proxy: ServerSessionState,
    cancel: CancellationToken,
    state: Arc<Mutex<ConnectionState>>,
    wake: Arc<Notify>,
    offline: Arc<AtomicBool>,
    cached_hello: Arc<Mutex<Option<serde_json::Value>>>,
) {
    emit_state(&app, &state, ConnectionState::Connecting);
    app.pick_origin().await;
    if !app.authenticated() {
        return;
    }
    #[cfg(target_os = "android")]
    app.publish_origin();

    let mut opened_once = false;
    let mut attempt: u32 = 0;
    loop {
        if !app.authenticated() {
            break;
        }
        if offline.load(Ordering::Acquire) {
            emit_state(&app, &state, ConnectionState::Disconnected);
            tokio::select! { biased; _ = cancel.cancelled() => break, _ = wake.notified() => continue }
        }
        let outcome = open_one_stream(
            &app,
            &proxy,
            &cancel,
            &state,
            &wake,
            &offline,
            &cached_hello,
            &mut opened_once,
        )
        .await;
        if cancel.is_cancelled() {
            break;
        }
        match outcome {
            StreamOutcome::ForceLogout(reason) => {
                app.force_logout(reason);
                break; // no retry — a stale/revoked token would 401-loop
            }
            StreamOutcome::Cancelled => break,
            StreamOutcome::ForcedReconnect => {
                attempt = 0;
                emit_state(&app, &state, ConnectionState::Connecting);
                continue;
            }
            StreamOutcome::StreamClosed | StreamOutcome::Err => {
                // Preserve the existing origin race after a network error: a successful selection
                // reopens immediately. Server-side closure goes through the bounded backoff.
                if matches!(outcome, StreamOutcome::Err) {
                    let picked = app.pick_origin().await;
                    if !app.authenticated() {
                        break;
                    }
                    if picked.is_some() {
                        #[cfg(target_os = "android")]
                        app.publish_origin();
                        warn!("sse: origin race after Err succeeded → reopen at once (no backoff)");
                        attempt = 0;
                        continue;
                    }
                }
                emit_state(&app, &state, ConnectionState::Reconnecting);
                attempt = attempt.saturating_add(1);
                // Full-jitter backoff (parity with the worker): random(0, min(1000·2^attempt, 30000)).
                let ceil = (1000u64 << attempt.min(5)).min(30_000);
                let delay = Duration::from_millis(jitter(ceil));
                // Announce the scheduled delay so the renderer's countdown chip can tick (the JS side owns
                // the live clock). Backend→frontend events need no capability; same channel as the other
                // realtime events. An early wake (retry / online) resolves the select before
                // `delay` elapses; the next failure re-emits, the next open clears it via the state event.
                app.reconnect_in(delay.as_millis() as u64);
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = wake.notified() => {
                        // online / user-retry / network-change → retry at once (reset attempt); offline →
                        // retry fails fast and backs off again. The pick_origin_race just below re-races on
                        // the changed topology (the other origin may now be reachable).
                        if !offline.load(Ordering::Acquire) {
                            attempt = 0;
                        }
                    }
                    _ = tokio::time::sleep(delay) => {}
                }
                // Full-disconnect RECONNECT: race BOTH origins (the concurrent race) to find the reachable
                // one before reopening. This + login init are the only two places the concurrent race runs.
                // If both are still down, the active is unchanged → the next open fails → backoff again.
                app.pick_origin().await;
                #[cfg(target_os = "android")]
                if app.authenticated() {
                    app.publish_origin();
                }
            }
        }
    }
    emit_state(&app, &state, ConnectionState::Closed);
}

/// Merge one inbound SSE frame into the cached HELLO so a later attachment hands a re-attached
/// webview a FRESH handshake (a retained open stream does not re-push HELLO on its own). `HELLO` replaces
/// the cache wholesale; each incremental revision frame patches its matching field. Additive — the caller
/// still emits the frame to the live webview. Best-effort: a missing/malformed field is skipped (never
/// panics); incremental frames before the first HELLO are dropped (no partial cached handshake).
fn merge_cached_hello(
    cached: &Arc<Mutex<Option<serde_json::Value>>>,
    event: &str,
    data: &serde_json::Value,
) {
    let mut guard = match cached.lock() {
        Ok(g) => g,
        Err(_) => return, // poisoned — leave the cache; the next HELLO reseeds it
    };
    if event == "HELLO" {
        *guard = Some(data.clone());
        return;
    }
    // Incremental merges apply only once HELLO has seeded the cache.
    let Some(obj) = guard.as_mut().and_then(|v| v.as_object_mut()) else {
        return;
    };
    match event {
        "STATE_FEED_UPDATED" | "THREAD_FEED_UPDATED" => {
            let (input, output) = if event == "STATE_FEED_UPDATED" {
                ("feedId", "stateFeedEndId")
            } else {
                ("threadFeedEndId", "threadFeedEndId")
            };
            if let Some(inc) = data.get(input).and_then(|v| v.as_i64()) {
                let cur = obj.get(output).and_then(|v| v.as_i64());
                if cur.is_none_or(|c| inc >= c) {
                    obj.insert(output.to_string(), serde_json::Value::from(inc));
                }
            }
        }
        "REQUEST_ATTENTION" => {
            for key in ["stateFeedEndId", "threadFeedEndId"] {
                if let Some(head) = data[key].as_i64().filter(|head| *head >= 0) {
                    if obj.get(key).and_then(|value| value.as_i64()).is_none_or(|old| head >= old) {
                        obj.insert(key.into(), head.into());
                    }
                }
            }
        }
        _ => {}
    }
}

#[cfg(all(test, desktop))]
#[path = "tests/cached_hello_merge_tests.rs"]
mod cached_hello_merge_tests;

#[derive(Default)]
struct StateFeedHead {
    hello: bool,
    target: i64,
}

impl StateFeedHead {
    fn accept(&mut self, event: &str, data: &serde_json::Value) -> Option<i64> {
        if event == "HELLO" {
            self.hello = true;
        } else if event != "STATE_FEED_UPDATED" && event != "REQUEST_ATTENTION" {
            return None;
        }
        let key = if event == "HELLO" || event == "REQUEST_ATTENTION" {
            "stateFeedEndId"
        } else {
            "feedId"
        };
        let target = data
            .get(key)
            .and_then(|value| value.as_i64())
            .filter(|id| *id >= 0)?;
        self.target = self.target.max(target);
        self.hello.then_some(self.target)
    }
}

#[cfg(test)]
mod request_wake_tests {
    use super::*;
    #[test]
    fn independent_request_heads_never_require_the_other_feed() {
        let mut state = StateFeedHead::default();
        let mut thread = ThreadFeedHead::default();
        let hello = serde_json::json!({"userId":1,"stateFeedEndId":2,"threadFeedEndId":3});
        state.accept("HELLO",&hello); thread.accept("HELLO",&hello);
        let personal = serde_json::json!({"stateFeedEndId":4});
        assert_eq!(state.accept("REQUEST_ATTENTION",&personal),Some(4));
        assert_eq!(thread.accept("REQUEST_ATTENTION",&personal),None);
        let group = serde_json::json!({"threadFeedEndId":5});
        assert_eq!(state.accept("REQUEST_ATTENTION",&group),None);
        assert_eq!(thread.accept("REQUEST_ATTENTION",&group),Some(5));
    }
}

#[derive(Default)]
struct ThreadFeedHead {
    hello: bool,
    target: i32,
}

impl ThreadFeedHead {
    fn accept(&mut self, event: &str, data: &serde_json::Value) -> Option<i32> {
        if event != "HELLO" && event != "THREAD_FEED_UPDATED" && event != "REQUEST_ATTENTION" {
            return None;
        }
        if event == "HELLO" {
            self.hello = true;
        }
        let target = data
            .get("threadFeedEndId")
            .and_then(|value| value.as_i64())
            .and_then(|value| i32::try_from(value).ok())
            .filter(|value| *value >= 0)?;
        self.target = self.target.max(target);
        self.hello.then_some(self.target)
    }
}

const HELLO_TIMEOUT: Duration = Duration::from_secs(10);

// The run owns the login lease. HELLO carries server identifiers, not the local login UUID.
fn valid_hello(data: &serde_json::Value) -> Option<(i32, i64)> {
    let user = data["userId"].as_i64()?;
    let session = data["sessionId"].as_i64()?;
    let state = data["stateFeedEndId"].as_i64()?;
    let thread = i32::try_from(data["threadFeedEndId"].as_i64()?).ok()?;
    if user <= 0 || session <= 0 || state < 0 || thread < 0 {
        return None;
    }
    Some((i32::try_from(user).ok()?, session))
}

#[test]
fn hello_validates_wire_fields_without_a_cache_lookup() {
    let hello = serde_json::json!({
        "userId": 42, "sessionId": 17, "stateFeedEndId": 0, "threadFeedEndId": 0
    });
    assert_eq!(valid_hello(&hello), Some((42, 17)));
    for key in ["userId", "sessionId", "stateFeedEndId", "threadFeedEndId"] {
        let mut invalid = hello.clone();
        invalid[key] = serde_json::json!(-1);
        assert_eq!(valid_hello(&invalid), None);
        invalid[key] = serde_json::Value::Null;
        assert_eq!(valid_hello(&invalid), None);
    }
}

/// Open + consume one SSE stream until it ends (clean close / error / stale / cancel / force-logout).
#[allow(clippy::too_many_arguments)]
async fn open_one_stream(
    app: &Arc<crate::realtime::Run>,
    proxy: &ServerSessionState,
    cancel: &CancellationToken,
    state: &Arc<Mutex<ConnectionState>>,
    wake: &Notify,
    offline: &AtomicBool,
    cached_hello: &Arc<Mutex<Option<serde_json::Value>>>,
    opened_once: &mut bool,
) -> StreamOutcome {
    // A selection made before this attempt already applies to its URL. Consume that stored wake
    // before reading the endpoint, so our own bootstrap race does not immediately close the new stream.
    let _ = proxy.origin_notify.notified().now_or_never();
    let Some(endpoint) = app.endpoint() else {
        return StreamOutcome::Cancelled;
    };
    let origin = endpoint.origin;
    let token = endpoint.credential;
    let client = endpoint.client;
    let feed_cancel = cancel.child_token();
    let _feed_guard = feed_cancel.clone().drop_guard();
    let (feed_wakes, mut feed_receiver) = tokio::sync::watch::channel::<Option<i32>>(None);
    let receipt_cancel = cancel.child_token();
    let _receipt_guard = receipt_cancel.clone().drop_guard();
    let (receipt_wakes, mut receipt_receiver) =
        tokio::sync::watch::channel::<Option<(String, i32)>>(None);
    let receipt_url = format!("{}/api/v1/events/receipt", origin.trim_end_matches('/'));
    let receipt_token = token.clone();
    let receipt_client = client.clone();
    // This task is independent of the stream reader and the thread-feed projection. A fixed
    // window (not trailing debounce) coalesces continuous message wakes without delaying FCM.
    crate::realtime::spawn(app.clone(), async move {
        loop {
            tokio::select! {
                _ = receipt_cancel.cancelled() => break,
                changed = receipt_receiver.changed() => if changed.is_err() { break; },
            }
            let Some(mut latest) = receipt_receiver.borrow_and_update().clone() else {
                continue;
            };
            let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
            loop {
                tokio::select! {
                    _ = receipt_cancel.cancelled() => return,
                    changed = receipt_receiver.changed() => {
                        if changed.is_err() { return; }
                        if let Some(receipt) = receipt_receiver.borrow_and_update().clone() {
                            if receipt.0 != latest.0 || receipt.1 >= latest.1 {
                                latest = receipt;
                            }
                        }
                    },
                    _ = tokio::time::sleep_until(deadline) => break,
                }
            }
            let send = |receipt: &(String, i32)| {
                receipt_client
                    .post(&receipt_url)
                    .bearer_auth(&receipt_token)
                    .json(&serde_json::json!({
                        "sseUuid": &receipt.0,
                        "threadFeedEndId": receipt.1,
                    }))
                    .timeout(Duration::from_secs(2))
                    .send()
            };
            let success = tokio::select! {
                _ = receipt_cancel.cancelled() => return,
                success = async { receipt_accepted(send(&latest).await).await } => success,
            };
            if !success && !receipt_receiver.has_changed().unwrap_or(false) {
                tokio::select! {
                    _ = receipt_cancel.cancelled() => return,
                    changed = receipt_receiver.changed() => if changed.is_ok() { continue; } else { return; },
                    _ = tokio::time::sleep(Duration::from_secs(1)) => {},
                }
                tokio::select! {
                    _ = receipt_cancel.cancelled() => return,
                    success = async { receipt_accepted(send(&latest).await).await } => {
                        if !success { warn!("SSE receipt retry was not acknowledged"); }
                    },
                }
            }
        }
    });
    let state_target_for_feed = Arc::new(AtomicI64::new(0));
    let feed_state_target = state_target_for_feed.clone();
    let feed_app = app.clone();
    let feed_proxy = proxy.clone();
    // The stream owns one coalescing consumer. Never wait for HTTP/database work in the SSE reader.
    crate::realtime::spawn(app.clone(), async move {
        loop {
            tokio::select! {
                _ = feed_cancel.cancelled() => break,
                changed = feed_receiver.changed() => if changed.is_err() { break; },
            }
            let Some(target) = *feed_receiver.borrow_and_update() else {
                continue;
            };
            if !feed_app.authenticated() {
                break;
            }
            // Structural state-feed rows must exist before thread metadata and notification
            // projections use them. Both state wakes and this barrier share Rust's state lane.
            let intent = match crate::native_db::attention::NativeThreadFeedIntent::capture(
                feed_app.app(),
                &feed_proxy,
                crate::native_db::attention::FeedBoundary::Through(target),
            ) {
                Ok(intent) => intent,
                Err(error) => {
                    warn!("thread feed wake unavailable: {error}");
                    continue;
                }
            };
            #[cfg(any(target_os = "android", desktop))]
            let feed_work = intent.database_work();
            let state_target = feed_state_target.load(Ordering::Acquire);
            let state_result = tokio::select! {
                _ = feed_cancel.cancelled() => break,
                result = intent.state_barrier(crate::native_db::attention::FeedBoundary::Through(state_target)) => result,
            };
            if let Err(error) = state_result {
                warn!("state feed barrier before thread feed failed: {error}");
                continue;
            }
            let result = tokio::select! {
                _ = feed_cancel.cancelled() => break,
                result = intent.synchronize() => result,
            };
            if !feed_app.authenticated() || feed_cancel.is_cancelled() {
                break;
            }
            match result {
                Ok(result) => {
                    #[cfg(target_os = "macos")]
                    if let Some(handle) = feed_app.app() {
                        if let Err(error) = crate::desktop_badge::refresh_owned(
                            handle.clone(), feed_work.clone(),
                        ).await {
                            warn!("native unread badge refresh failed: {error}");
                        }
                    }
                    #[cfg(target_os = "android")]
                    {
                        // Assembly shares the exact cache view captured before the structural barrier.
                        let batch = tokio::select! { biased;
                            _ = feed_cancel.cancelled() => break,
                            result = crate::native_db::notifications::from_result(feed_work, &result) => result,
                        };
                        if let Ok(batch) = batch {
                            let source = feed_app.clone();
                            tauri::async_runtime::spawn(async move {
                                if source.authenticated() && crate::android_notifications::deliver_batch(batch, true).await.is_err() {
                                    warn!("Android notification delivery failed");
                                }
                            });
                        }
                    }
                    #[cfg(desktop)]
                    if let Some(handle) = feed_app.app() {
                        let batch = tokio::select! { biased;
                            _ = feed_cancel.cancelled() => break,
                            result = crate::native_db::notifications::from_result(feed_work.clone(), &result) => result,
                        };
                        match batch {
                            Ok(batch) => {
                                let delivery = tokio::select! { biased;
                                    _ = feed_cancel.cancelled() => break,
                                    result = crate::desktop_notifications::deliver_batch(handle.clone(), batch) => result,
                                };
                                if let Err(error) = delivery {
                                    warn!("native notification delivery failed: {error}");
                                }
                            }
                            Err(error) => warn!("native notification assembly failed: {error}"),
                        }
                    }
                    if let Some(error) = &result.error {
                        warn!("thread feed wake failed; next wake retries: {error}");
                    }
                }
                Err(error) => warn!("thread feed wake unavailable; next wake retries: {error}"),
            }
        }
    });
    let (state_wakes, mut state_receiver) = tokio::sync::watch::channel::<Option<i64>>(None);
    let state_app = app.clone();
    let state_events = crate::realtime::NativeEvents::capture(app.app());
    let state_proxy = proxy.clone();
    let state_cancel = cancel.child_token();
    let _state_guard = state_cancel.clone().drop_guard();
    crate::realtime::spawn(app.clone(), async move {
        loop {
            tokio::select! {
                _ = state_cancel.cancelled() => break,
                changed = state_receiver.changed() => if changed.is_err() { break; },
            }
            let Some(target) = *state_receiver.borrow_and_update() else {
                continue;
            };
            if !state_app.authenticated() {
                break;
            }
            let result = tokio::select! {
                _ = state_cancel.cancelled() => break,
                result = crate::native_db::state_feed_sync::synchronize(&state_proxy, crate::native_db::attention::FeedBoundary::Through(target)) => result,
            };
            if !state_app.authenticated() || state_cancel.is_cancelled() {
                break;
            }
            match result {
                Ok(_) => {
                    // State commits publish UI events inside the state executor.
                    // Only resource scheduling remains here; no notification projection
                    // or unrelated thread-feed wake follows a state-only commit.
                    if let Ok((work, request)) = crate::realtime::WORK_RUN.try_with(|run| run.login_request())
                        .unwrap_or_else(|_| {
                            let work = crate::native_db::capture_database_work()?;
                            let request = crate::login_request::LoginRequest::capture(&state_proxy, work.owner().clone())?;
                            Ok((work, request))
                        })
                    {
                        crate::native_db::resource_scheduler::schedule_pending(
                            work,
                            request,
                            state_events.clone(),
                        );
                    }
                }
                Err(error) => warn!("state feed wake failed; next wake retries: {error}"),
            }
        }
    });
    let mut state_head = StateFeedHead::default();
    let mut feed_head = ThreadFeedHead::default();
    let url = format!("{}/api/v1/events", origin.trim_end_matches('/'));
    // Bound the connect/headers phase: a server that never responds must not hang startup.
    let request = crate::http_stream::open(
        client
            .get(&url)
            .header("accept", "text/event-stream")
            .header("authorization", format!("Bearer {}", token)),
    );
    let response = tokio::select! { biased;
        _ = cancel.cancelled() => return StreamOutcome::Cancelled,
        outcome = async {
            loop {
                wake.notified().await;
                if let Some(outcome) = control_wake_outcome(offline, &app.force) { break outcome; }
            }
        } => return outcome,
        result = request => result,
    };
    if !app.authenticated() {
        return StreamOutcome::Cancelled;
    }
    let resp = match response {
        Ok(r) => r,
        Err(error) => {
            warn!("sse connect failed: {error:?}");
            return StreamOutcome::Err;
        }
    };
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        warn!("sse connect to {url} got 401 — session revoked/expired, forcing logout");
        return StreamOutcome::ForceLogout(None); // session dead — no retry
    }
    if !resp.status().is_success() {
        warn!(
            "sse connect to {url} returned unexpected status {}",
            resp.status()
        );
        return StreamOutcome::Err;
    }

    // Headers received → open. Emit the backfill pulse BEFORE `open` on every open after the first (the
    // `openedOnce` rule, mirrors sse.worker.ts) so a reconnect drives the same downstream catch-up.
    if *opened_once {
        app.reconnect();
    }
    *opened_once = true;
    emit_state(app, state, ConnectionState::Open);

    let hello_deadline = tokio::time::sleep(HELLO_TIMEOUT);
    tokio::pin!(hello_deadline);
    let mut framer = sse_framer::SseFramer::new();
    let mut stream = crate::http_stream::Body::new(resp);
    loop {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => return StreamOutcome::Cancelled,
            _ = &mut hello_deadline, if !feed_head.hello => return StreamOutcome::StreamClosed,
            // Global routing observations may prompt a new probe, but this run can select only its
            // captured candidates. A changed configuration requires explicit lifecycle replacement.
            _ = proxy.origin_notify.notified() => return StreamOutcome::StreamClosed,
            _ = proxy.token_notify.notified() => {
                if !app.authenticated() { return StreamOutcome::Cancelled; }
            },
            _ = wake.notified() => {
                // Network transitioned or the user hit retry. Offline → drop the stream and reconnect
                // (the next attempt fails fast, backs off). Online while a healthy stream is open → no-op
                // (avoid churning a working connection); the loop re-enters the select.
                if let Some(outcome) = control_wake_outcome(offline, &app.force) {
                    return outcome;
                }
            }
            chunk = stream.next() => match chunk {
                Ok(None) => return StreamOutcome::StreamClosed,
                Err(error) => {
                    warn!("sse receive failed: {error:?}");
                    return StreamOutcome::Err;
                },
                Ok(Some(bytes)) => {
                    if bytes.is_empty() { continue; }
                    for byte in bytes {
                        let content = match framer.push(byte) {
                            Ok(Some(content)) => content,
                            Ok(None) => continue,
                            Err(error) => {
                                warn!("sse framing failed: {error}");
                                return StreamOutcome::Err;
                            }
                        };
                        if !app.authenticated() { return StreamOutcome::Cancelled; }
                        if let Some(parsed) = parse_sse_frame(&content) {
                            // if/else-if (not `match parsed.event.as_str()`): the scrutinee of a match
                            // would borrow `parsed.event` for the whole match, blocking the move in the
                            // else branch. The `.as_str()` borrows in each condition end at the `)`.
                            if parsed.event.as_str() == "SSE_REPLACED" {
                                // A newer stream owns this device session. Do not reconnect
                                // automatically and evict it in a loop.
                                return StreamOutcome::Cancelled;
                            } else if parsed.event.as_str() == "FORCE_LOGOUT" {
                                let reason = parsed
                                    .data
                                    .get("message")
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.to_string());
                                return StreamOutcome::ForceLogout(reason);
                            } else {
                                if parsed.event == "THREAD_FEED_UPDATED" {
                                    if let (Some(uuid), Some(head)) = (
                                        parsed.data.get("sseUuid").and_then(|v| v.as_str()),
                                        parsed.data.get("threadFeedEndId").and_then(|v| v.as_i64())
                                            .and_then(|value| i32::try_from(value).ok())
                                            .filter(|value| *value >= 0),
                                    ) {
                                        receipt_wakes.send_replace(Some((uuid.to_owned(), head)));
                                    }
                                }
                                // Cache/merge the frame into the cached HELLO (additive) BEFORE emitting it
                                // — the borrows (as_str / &data) end at the call's `)`, so the move into the
                                // payload below is unaffected (same scoping rule the FORCE_LOGOUT branch uses).
                                if parsed.event == "HELLO" {
                                    let Some(_identity) = valid_hello(&parsed.data) else {
                                        warn!("Invalid SSE HELLO; dropping the stream");
                                        return StreamOutcome::StreamClosed;
                                    };
                                    #[cfg(target_os = "android")]
                                    if let Some(host) = &app.host {
                                        let (user, session) = _identity;
                                        host.identity(app, user, session);
                                        if let Some(call) = parsed.data.get("activeCall") {
                                            if call["state"].as_str() == Some("ringing") && call["isCaller"].as_bool() == Some(false) {
                                                // Establish the call before forwarding later SDP/ICE.
                                                host.incoming_call(app, call.clone());
                                            }
                                        }
                                    }
                                    // Catch up the namespace change feed on every (re)connect. The
                                    // drain reads the durable cursor first, so an up-to-date login
                                    // costs one empty page; the browser shell instead compares the
                                    // HELLO anchor before pulling.
                                    // Android: record the session's server push slot and reconcile
                                    // native FCM registration (Rust owns the credential; the
                                    // WebView is not involved).
                                    #[cfg(target_os = "android")]
                                    {
                                        let push_data = parsed.data.clone();
                                        let push_cancel = cancel.child_token();
                                        let push_app = app.clone();
                                        crate::realtime::spawn(app.clone(), async move {
                                            if push_cancel.is_cancelled() || !push_app.authenticated() { return; }
                                            crate::push_registration::on_hello(&push_data);
                                            if let Ok((work, request)) = push_app.login_request() {
                                                if let Err(error) = crate::push_registration::reconcile(work, request).await {
                                                    warn!("push registration failed; next HELLO retries: {error}");
                                                }
                                            }
                                        });
                                    }
                                    if let Ok((work, request)) = app.login_request() {
                                        crate::native_db::resource_scheduler::schedule_pending(
                                            work.clone(),
                                            request,
                                            crate::realtime::NativeEvents::for_database_work(app.app(), work),
                                        );
                                        let ns_proxy = proxy.clone();
                                        let ns_cancel = cancel.child_token();
                                        crate::realtime::spawn(app.clone(), async move {
                                            let result = tokio::select! { biased;
                                                _ = ns_cancel.cancelled() => return,
                                                result = crate::native_db::namespace_feed::synchronize(
                                                    &ns_proxy,
                                                ) => result,
                                            };
                                            if let Err(error) = result {
                                                warn!(
                                                    "profile-namespace catch-up failed; next wake retries: {error}"
                                                );
                                            }
                                        });
                                    }
                                }
                                // HELLO is cached atomically with delivery by the renderer port.
                                if parsed.event != "HELLO" {
                                    merge_cached_hello(cached_hello, parsed.event.as_str(), &parsed.data);
                                }
                                if let Some(head) = state_head.accept(&parsed.event, &parsed.data) {
                                    state_target_for_feed.store(head, Ordering::Release);
                                    state_wakes.send_replace(Some(head));
                                }
                                if let Some(head) = feed_head.accept(&parsed.event, &parsed.data) {
                                    feed_wakes.send_replace(Some(head));
                                }
                                if parsed.event == "THREAD_FEED_UPDATED" || parsed.event == "STATE_FEED_UPDATED" { continue; }
                                if parsed.event == "PROFILE_AVAILABLE" {
                                    if feed_head.hello {
                                        let profile_app = app.clone();
                                        let profile_proxy = proxy.clone();
                                        let profile_data = parsed.data;
                                        let profile_cancel = cancel.child_token();
                                        crate::realtime::spawn(app.clone(), async move {
                                            let result = tokio::select! { biased;
                                                _ = profile_cancel.cancelled() => return,
                                                result = crate::native_db::attention::materialize_profile_event(
                                                &profile_proxy,
                                                &profile_data,
                                                ) => result,
                                            };
                                            if !profile_app.authenticated() || profile_cancel.is_cancelled() { return; }
                                            match result {
                                                Ok(()) => {
                                                    crate::native_db::profile_subscriptions::wake("PROFILE_AVAILABLE", &profile_data);
                                                    let _ = profile_app.emit(
                                                        SseEventPayload {
                                                            event: "PROFILE_AVAILABLE".into(),
                                                            status: 0,
                                                            message: "local profile committed".into(),
                                                            data: profile_data,
                                                        },
                                                    );
                                                }
                                                Err(error) => warn!("materialize profile event: {error}"),
                                            }
                                        });
                                        continue;
                                    }
                                }
                                if parsed.event == "PROFILE_UNAVAILABLE" {
                                    if feed_head.hello {
                                        crate::native_db::profile_subscriptions::wake(&parsed.event, &parsed.data);
                                    }
                                }
                                if parsed.event == "PROFILE_NAMESPACE_UPDATED" {
                                    // Rust owns the native namespace change-feed drain: converged
                                    // pairs wake the subscription flights and warm undemanded
                                    // bindings, so the event needs no renderer round trip.
                                    if feed_head.hello {
                                        let ns_proxy = proxy.clone();
                                        let ns_cancel = cancel.child_token();
                                        crate::realtime::spawn(app.clone(), async move {
                                            let result = tokio::select! { biased;
                                                _ = ns_cancel.cancelled() => return,
                                                result = crate::native_db::namespace_feed::synchronize(
                                                    &ns_proxy,
                                                ) => result,
                                            };
                                            if let Err(error) = result {
                                                warn!(
                                                    "profile-namespace drain failed; next wake retries: {error}"
                                                );
                                            }
                                        });
                                    }
                                    continue;
                                }
                                let _ = app.emit(
                                    SseEventPayload {
                                        event: parsed.event,
                                        status: 0,
                                        message: "new message".to_string(),
                                        data: parsed.data,
                                    },
                                );
                            }
                        }
                    }
                }
            },
        }
    }
}

/// Full-jitter delay in `[0, ceil)` ms. Subsec nanos of the wall clock is plenty of entropy for backoff
/// spread (the timing is not a secret) and avoids pulling in a `rand` dependency.
fn jitter(ceil: u64) -> u64 {
    if ceil == 0 {
        return 0;
    }
    let n = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos() as u64)
        .unwrap_or(0);
    n % ceil
}

#[path = "sse_framer.rs"]
pub(crate) mod sse_framer;

/// Parse one frame's text into `{event, data}`. Implements the SSE wire slice the JS worker does: a line
/// starting with `:` is a comment; one leading space after the `field:` colon is stripped; multiple
/// `data:` lines join with `\n`; `id`/`retry`/unknown fields are dropped. A frame with no `event:` field
/// → `None` (dropped — e.g. the leading `: connected`). A non-empty `data:` payload that fails to parse
/// as JSON → `None` (drop the frame, keep the stream alive — NOT the worker's `JSON.parse`-throws-kills-
/// the-stream behavior).
pub(crate) fn parse_sse_frame(content: &[u8]) -> Option<ParsedFrame> {
    let text = std::str::from_utf8(content).ok()?;
    let mut event: Option<String> = None;
    let mut data_lines: Vec<String> = Vec::new();
    for line in text.split(|c: char| c == '\n' || c == '\r') {
        if line.is_empty() || line.starts_with(':') {
            continue;
        }
        let (field, mut value) = match line.find(':') {
            Some(idx) => (&line[..idx], &line[idx + 1..]),
            None => (line, ""),
        };
        if value.starts_with(' ') {
            value = &value[1..];
        }
        match field {
            "event" => event = Some(value.to_string()),
            "data" => data_lines.push(value.to_string()),
            _ => {}
        }
    }
    let event = event?;
    if event.is_empty() || event == SSE_HEARTBEAT_EVENT {
        return None;
    }
    let joined = data_lines.join("\n");
    let data = if joined.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_str::<serde_json::Value>(&joined).ok()?
    };
    Some(ParsedFrame { event, data })
}

// The shared runtime parser and receive deadline behave identically on all hosts.
#[cfg(test)]
#[path = "tests/sse_parser_tests.rs"]
mod sse_parser_tests;

#[cfg(test)]
#[path = "tests/sse_liveness_tests.rs"]
mod sse_liveness_tests;
