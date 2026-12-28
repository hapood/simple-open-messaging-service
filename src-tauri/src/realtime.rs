//! Platform-independent ownership and publication boundary for the shared SSE protocol.
use crate::ServerSessionState;
use serde_json::Value;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

#[path = "realtime_renderer.rs"]
pub(crate) mod renderer;

static RUNTIME: std::sync::OnceLock<Supervisor> = std::sync::OnceLock::new();
pub(crate) fn runtime() -> &'static Supervisor {
    RUNTIME.get_or_init(Supervisor::new)
}

pub(crate) enum RendererEvent {
    Event(Value),
    State(String),
    ReconnectIn(u64),
    ForceLogout(Option<String>),
    Reconnect,
}

#[cfg(target_os = "android")]
type Host = Arc<crate::android_realtime::Host>;
#[cfg(not(target_os = "android"))]
type Host = tauri::AppHandle;

struct RunIdentity {
    work: crate::login_connection::DatabaseWork,
    request: crate::login_request::LoginRequest,
    selected: Mutex<(crate::login_request::LoginEndpoint, crate::OriginMode)>,
}

impl RunIdentity {
    fn capture(proxy: &ServerSessionState) -> Result<Self, String> {
        let work = crate::native_db::capture_database_work()?;
        let request = crate::login_request::LoginRequest::capture(proxy, work.owner().clone())?;
        Self::new(work, request)
    }

    fn new(
        work: crate::login_connection::DatabaseWork,
        request: crate::login_request::LoginRequest,
    ) -> Result<Self, String> {
        work.assert_current().map_err(|e| e.to_string())?;
        let selected = Mutex::new((request.endpoint()?, request.endpoint_mode()));
        Ok(Self {
            work,
            request,
            selected,
        })
    }

    fn retry(&self) -> Result<Self, String> {
        // A transport retry may refresh a deliberately repaired cache view, never its login owner.
        let work = self
            .work
            .owner()
            .capture_database_work()
            .map_err(|e| e.to_string())?;
        let selected = self
            .selected
            .lock()
            .map_err(|_| "selected route lock poisoned")?;
        Self::new(work, self.request.at_endpoint(&selected.0))
    }
}

pub(crate) struct Run {
    /// Private worker generation; callbacks carry this value through platform queues.
    pub lease: u64,
    /// Stable OS owner handle. Rebinding an account/cache worker does not change its service owner.
    owner_lease: AtomicU64,
    generation: Arc<AtomicU64>,
    admission: Arc<Mutex<()>>,
    pub cancel: CancellationToken,
    pub wake: Arc<Notify>,
    pub offline: Arc<AtomicBool>,
    pub force: AtomicBool,
    pub state: Mutex<String>,
    pub hello: Arc<Mutex<Option<Value>>>,
    // A desktop host can receive a 401 before the first WebView attaches.
    forced_logout: Mutex<Option<RendererEvent>>,
    identity: std::sync::OnceLock<RunIdentity>,
    proxy: ServerSessionState,
    pub(crate) host: Option<Host>,
}
impl Run {
    pub fn owner(&self) -> u64 {
        self.owner_lease.load(Ordering::Acquire)
    }
    pub(crate) fn transport_active(&self) -> bool {
        !self.cancel.is_cancelled() && self.generation.load(Ordering::Acquire) == self.lease
    }
    pub fn active(&self) -> bool {
        self.transport_active()
            && self
                .identity
                .get()
                .is_none_or(|identity| identity.work.assert_current().is_ok())
    }
    pub fn authenticated(&self) -> bool {
        self.identity.get().is_some() && self.active()
    }
    pub fn bind_identity(&self) -> bool {
        if self.identity.get().is_none() {
            if let Ok(identity) = RunIdentity::capture(&self.proxy) {
                let _ = self.identity.set(identity);
            }
        }
        self.authenticated()
    }
    pub(crate) fn login_request(
        &self,
    ) -> Result<
        (
            crate::login_connection::DatabaseWork,
            crate::login_request::LoginRequest,
        ),
        String,
    > {
        if !self.authenticated() {
            return Err("realtime work lease expired".into());
        }
        let identity = self.identity.get().ok_or("native login is not admitted")?;
        let route = identity
            .selected
            .lock()
            .map_err(|_| "selected route lock poisoned")?;
        Ok((
            identity.work.clone(),
            identity.request.at_endpoint(&route.0),
        ))
    }
    pub(crate) fn endpoint(&self) -> Option<crate::login_request::LoginEndpoint> {
        if !self.authenticated() {
            return None;
        }
        self.identity
            .get()?
            .selected
            .lock()
            .ok()
            .map(|route| route.0.clone())
    }
    pub(crate) fn login_cancellation(&self) -> Option<CancellationToken> {
        self.identity
            .get()
            .map(|identity| identity.work.cancellation())
    }
    pub fn force_logout(&self, reason: Option<String>) {
        if !self.authenticated() {
            return;
        }
        renderer::publish(self, &RendererEvent::ForceLogout(reason.clone()));
        #[cfg(target_os = "android")]
        if let Some(host) = &self.host {
            host.force_logout(self, reason.as_deref());
        }
    }
    pub fn reconnect_in(&self, delay: u64) {
        renderer::publish(self, &RendererEvent::ReconnectIn(delay));
    }
    pub fn reconnect(&self) {
        renderer::publish(self, &RendererEvent::Reconnect);
    }
    pub fn app(&self) -> Option<&tauri::AppHandle> {
        #[cfg(not(target_os = "android"))]
        { self.host.as_ref() }
        #[cfg(target_os = "android")]
        { None }
    }
    #[cfg(target_os = "android")]
    pub fn publish_origin(&self) {
        let Some(identity) = self.identity.get() else {
            return;
        };
        let (origin, mode) = {
            let route = identity.selected.lock().unwrap();
            (
                route.0.origin.clone(),
                format!("{:?}", route.1).to_lowercase(),
            )
        };
        if let Some(host) = &self.host {
            host.origin(self, &origin, &mode);
        }
    }
    pub async fn pick_origin(&self) -> Option<String> {
        if !self.authenticated() {
            return None;
        }
        let identity = self.identity.get()?;
        let cancellation = identity.work.cancellation();
        let (endpoint, mode) = tokio::select! { biased;
            _ = self.cancel.cancelled() => return None,
            _ = cancellation.cancelled() => return None,
            result = identity.request.select_endpoint() => result?,
        };
        let _admission = self.admission.lock().unwrap();
        if !self.authenticated() {
            return None;
        }
        let origin = endpoint.origin.clone();
        *identity.selected.lock().unwrap() = (endpoint, mode);
        Some(origin)
    }
    fn belongs_to(&self, login: &crate::login_session_store::LoginSessionId) -> bool {
        self.identity
            .get()
            .is_some_and(|i| i.work.owner().id() == login && i.work.assert_current().is_ok())
    }
    pub fn emit(&self, payload: impl serde::Serialize) -> Result<(), String> {
        let Some(identity) = self.identity.get() else {
            return Ok(());
        };
        let mut v = serde_json::to_value(payload).map_err(|e| e.to_string())?;
        v["loginSessionId"] = serde_json::json!(identity.work.owner().id());
        #[cfg(target_os = "android")]
        if let Some(host) = &self.host {
            if matches!(v["event"].as_str(), Some("CALL_SIGNAL" | "CALL_EVENT")) {
                host.call_frame(self, &v);
            }
        }
        renderer::publish(self, &RendererEvent::Event(v));
        Ok(())
    }
    pub fn set_state(&self, state: &str) {
        let bound = self.identity.get().is_some();
        if !self.transport_active() || (state != "closed" && bound && !self.authenticated()) {
            return;
        }
        renderer::publish(self, &RendererEvent::State(state.into()));
    }
    #[cfg(any(target_os = "android", test))]
    pub(crate) fn event_payload(&self, event: &str, message: &str, data: Value) -> Option<Value> {
        if !self.authenticated() {
            return None;
        }
        Some(login_event_payload(
            self.identity.get()?.work.owner().id(),
            event,
            message,
            data,
        ))
    }

    #[cfg(test)]
    pub fn replay_snapshot(&self) -> Option<Value> {
        let hello = self.event_payload("HELLO", "retained hello", self.replay()?)?;
        if !self.authenticated() {
            return None;
        }
        Some(
            serde_json::json!({ "generation": self.lease, "hello": hello,
            "loginSessionId": self.identity.get()?.work.owner().id() }),
        )
    }
    pub fn replay(&self) -> Option<Value> {
        if !self.authenticated() {
            return None;
        }
        self.hello.lock().unwrap().clone()
    }
}
pub(crate) struct Supervisor {
    next_owner: AtomicU64,
    generation: Arc<AtomicU64>,
    admission: Arc<Mutex<()>>,
    run: Mutex<Option<Arc<Run>>>,
}
impl Supervisor {
    pub fn new() -> Self {
        Self {
            next_owner: AtomicU64::new(0),
            generation: Arc::new(AtomicU64::new(0)),
            admission: Arc::new(Mutex::new(())),
            run: Mutex::new(None),
        }
    }
    #[cfg(any(desktop, test))]
    pub fn start(&self, proxy: ServerSessionState, host: Option<Host>) -> u64 {
        let identity = RunIdentity::capture(&proxy).ok();
        self.start_inner(proxy, host, false, None, false, identity)
    }
    #[cfg(target_os = "android")]
    pub fn replace(&self, proxy: ServerSessionState, host: Host) -> u64 {
        let identity = RunIdentity::capture(&proxy).ok();
        self.start_inner(proxy, Some(host), true, None, false, identity)
    }
    fn start_inner(
        &self,
        proxy: ServerSessionState,
        host: Option<Host>,
        replace: bool,
        expected: Option<(u64, u64)>,
        offline: bool,
        identity: Option<RunIdentity>,
    ) -> u64 {
        let mut slot = self.run.lock().unwrap();
        let owner = if let Some((owner, generation)) = expected {
            if !slot.as_ref().is_some_and(|r| r.owner() == owner && r.lease == generation) {
                return 0;
            }
            owner
        } else {
            self.next_owner.fetch_add(1, Ordering::AcqRel) + 1
        };
        if !replace {
            if let Some(run) = slot.as_ref() {
                if run.active() {
                    // Host readmission transfers the control lease without reopening SSE.
                    run.owner_lease.store(owner, Ordering::Release);
                    return owner;
                }
            }
        }
        let _admission = self.admission.lock().unwrap();
        let lease = self.generation.fetch_add(1, Ordering::AcqRel) + 1;
        if let Some(old) = slot.take() {
            old.cancel.cancel();
            old.wake.notify_one();
        }
        let run = Arc::new(Run {
            lease,
            owner_lease: AtomicU64::new(owner),
            generation: self.generation.clone(),
            admission: self.admission.clone(),
            cancel: CancellationToken::new(),
            wake: Arc::new(Notify::new()),
            offline: Arc::new(AtomicBool::new(offline)),
            force: AtomicBool::new(false),
            state: Mutex::new("closed".into()),
            hello: Arc::new(Mutex::new(None)),
            forced_logout: Mutex::new(None),
            identity: std::sync::OnceLock::new(),
            proxy: proxy.clone(),
            host,
        });
        if let Some(identity) = identity {
            let _ = run.identity.set(identity);
        }
        *slot = Some(run.clone());
        tauri::async_runtime::spawn(crate::sse::run_loop(run, proxy));
        owner
    }
    pub fn current(&self) -> Option<Arc<Run>> {
        self.run.lock().unwrap().clone()
    }
    #[cfg(any(target_os = "android", test))]
    pub fn stop(&self, lease: u64) {
        let old = {
            let mut slot = self.run.lock().unwrap();
            if !slot.as_ref().is_some_and(|r| r.owner() == lease) {
                return;
            }
            let _admission = self.admission.lock().unwrap();
            self.generation.fetch_add(1, Ordering::AcqRel);
            slot.take()
        };
        if let Some(run) = old {
            run.cancel.cancel();
            run.wake.notify_one();
        }
    }
    #[cfg(any(target_os = "android", test))]
    pub fn net(&self, lease: u64, online: bool, force: bool) {
        let slot = self.run.lock().unwrap();
        if let Some(run) = slot.as_ref().filter(|r| r.owner() == lease && r.active()) {
            run.offline.store(!online, Ordering::Release);
            if force {
                run.force.store(true, Ordering::Release);
            }
            run.wake.notify_one();
        }
    }
    /// Only an explicit request may replace a terminal worker. Network observations never reclaim a
    /// server-replaced stream. Return the authoritative lease so the OS adapter can rebind its handle.
    #[cfg(test)]
    pub fn retry(&self, lease: u64, force: bool) -> u64 {
        let Some(run) = self.current().filter(|r| r.owner() == lease) else {
            return 0;
        };
        self.retry_run(&run, lease, force)
    }
    fn retry_run(&self, run: &Run, lease: u64, force: bool) -> u64 {
        if run.forced_logout.lock().unwrap().is_some() {
            return 0;
        }
        let unbound = run.identity.get().is_none();
        if run.active() && (unbound || run.authenticated()) {
            let slot = self.run.lock().unwrap();
            if !slot.as_ref().is_some_and(|current| {
                current.owner() == lease && current.lease == run.lease && current.active()
            }) {
                return 0;
            }
            if force {
                run.force.store(true, Ordering::Release);
            }
            run.wake.notify_one();
            return lease;
        }
        let identity = match run.identity.get() {
            Some(identity) => match identity.retry() {
                Ok(identity) => Some(identity),
                Err(_) => return 0,
            },
            None => RunIdentity::capture(&run.proxy).ok(),
        };
        let offline = run.offline.load(Ordering::Acquire);
        self.start_inner(
            run.proxy.clone(),
            run.host.clone(),
            true,
            Some((lease, run.lease)),
            offline,
            identity,
        )
    }
    /// Explicit lifecycle admission may install a new login or cache view. Ordinary retries cannot.
    pub fn refresh_login_work(&self) {
        if let Some(run) = self.current() {
            let Ok(identity) = RunIdentity::capture(&run.proxy) else {
                return;
            };
            self.refresh_binding(&run, identity);
        }
    }
    fn refresh_binding(&self, run: &Arc<Run>, identity: RunIdentity) {
        let same_login = run
            .identity
            .get()
            .is_some_and(|old| old.work.owner().id() == identity.work.owner().id());
        if !run.active() || !same_login {
            self.start_inner(
                run.proxy.clone(),
                run.host.clone(),
                true,
                Some((run.owner(), run.lease)),
                run.offline.load(Ordering::Acquire),
                Some(identity),
            );
        }
    }

    #[cfg(any(target_os = "android", test))]
    pub fn is_current_generation(&self, generation: u64) -> bool {
        self.current().is_some_and(|r| {
            r.lease == generation && self.generation.load(Ordering::Acquire) == generation
        })
    }
    #[cfg(test)]
    pub fn state(&self) -> String {
        self.current()
            .filter(|r| r.active())
            .map(|r| r.state.lock().unwrap().clone())
            .unwrap_or_else(|| "closed".into())
    }
}

#[cfg(test)]
#[path = "tests/native_event_owner_tests.rs"]
mod native_event_owner_tests;

/// Serialize an event owned by an already captured login; adapters must preserve this envelope.
pub(crate) fn login_event_payload(
    login: &crate::login_session_store::LoginSessionId,
    event: &str,
    message: &str,
    data: Value,
) -> Value {
    serde_json::json!({
        "event": event,
        "status": 0,
        "message": message,
        "data": data,
        "loginSessionId": login,
    })
}

/// Capture at scheduling, rather than looking up the successor at completion.
#[derive(Clone)]
pub(crate) struct NativeEvents {
    work: Option<crate::login_connection::DatabaseWork>,
}
impl NativeEvents {
    pub fn capture(app: Option<&tauri::AppHandle>) -> Self {
        Self::new(app, crate::native_db::capture_database_work().ok())
    }

    pub(crate) fn for_database_work(
        app: Option<&tauri::AppHandle>,
        work: crate::login_connection::DatabaseWork,
    ) -> Self {
        Self::new(app, Some(work))
    }

    fn new(
        app: Option<&tauri::AppHandle>,
        work: Option<crate::login_connection::DatabaseWork>,
    ) -> Self {
        let _ = app;
        Self { work }
    }
    fn prepare_payload<T: serde::Serialize>(&self, payload: T) -> Result<Option<Value>, String> {
        let Some(work) = &self.work else {
            return Ok(None);
        };
        if work.assert_current().is_err() {
            return Ok(None);
        }
        let mut payload = serde_json::to_value(payload).map_err(|e| e.to_string())?;
        {
            payload
                .as_object_mut()
                .ok_or("native completion payload must be an object")?
                .insert(
                    "loginSessionId".into(),
                    serde_json::json!(work.owner().id()),
                );
        }
        if work.assert_current().is_err() {
            return Ok(None);
        }
        Ok(Some(payload))
    }

    pub fn emit(&self, payload: impl serde::Serialize) -> Result<(), String> {
        renderer::completion(self, payload)
    }
}

tokio::task_local! { pub(crate) static WORK_RUN: Arc<Run>; }
/// Carry the original lease into queued database jobs, not whichever run is current later.
pub(crate) fn spawn(run: Arc<Run>, work: impl std::future::Future<Output = ()> + Send + 'static) {
    tauri::async_runtime::spawn(WORK_RUN.scope(run, work));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity(proxy: &ServerSessionState) -> RunIdentity {
        let id =
            crate::login_session_store::LoginSessionId::try_from(uuid::Uuid::new_v4().to_string())
                .unwrap();
        let owner = crate::login_connection::LoginConnection::preparing(
            id,
            rusqlite::Connection::open_in_memory().unwrap(),
        );
        owner
            .begin_activation()
            .unwrap()
            .commit("fixture-credential".into())
            .unwrap();
        RunIdentity::new(
            owner.capture_database_work().unwrap(),
            crate::login_request::LoginRequest::capture(proxy, owner).unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn host_readmission_transfers_control_without_reopening_the_worker() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        let supervisor = Supervisor::new();
        let proxy = ServerSessionState::new();
        let first = supervisor.start(proxy.clone(), None);
        let retained = supervisor.current().unwrap();
        let next = supervisor.start(proxy, None);
        assert_ne!(first, next);
        assert_eq!(supervisor.current().unwrap().lease, retained.lease);
        supervisor.stop(first);
        supervisor.net(first, false, true);
        assert_eq!(supervisor.retry(first, true), 0);
        assert!(retained.active());
        assert!(!retained.offline.load(Ordering::Acquire));
        assert!(!retained.force.load(Ordering::Acquire));
        supervisor.stop(next);
    }

    #[test]
    fn authentication_loss_still_publishes_terminal_closed() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        let supervisor = Supervisor::new();
        let owner = supervisor.start(ServerSessionState::new(), None);
        let run = supervisor.current().unwrap();
        run.set_state("open");
        assert_eq!(*run.state.lock().unwrap(), "open");
        let identity = identity(&run.proxy);
        identity.work.owner().end().unwrap();
        assert!(run.identity.set(identity).is_ok());
        assert!(!run.authenticated());
        run.set_state("closed");
        assert_eq!(supervisor.state(), "closed");
        assert_eq!(*run.state.lock().unwrap(), "closed");
        run.cancel.cancel();
        supervisor.net(owner, false, false);
        assert!(!run.offline.load(Ordering::Acquire));
        supervisor.stop(owner);
    }

    #[test]
    fn replay_returns_one_generation_tagged_snapshot_and_rejects_cancelled_source() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        let supervisor = Supervisor::new();
        let proxy = ServerSessionState::new();
        let owner = supervisor.start(proxy.clone(), None);
        let run = supervisor.current().unwrap();
        run.offline.store(true, Ordering::Release);
        assert!(run.identity.set(identity(&proxy)).is_ok());
        assert!(run.bind_identity());
        let hello = serde_json::json!({"userId":41,"threadFeedEndId":7});
        *run.hello.lock().unwrap() = Some(hello.clone());
        let snapshot = run.replay_snapshot().unwrap();
        assert_eq!(snapshot["generation"], run.lease);
        assert_eq!(snapshot["hello"]["data"], hello);
        assert_eq!(snapshot["hello"]["event"], "HELLO");
        assert_eq!(snapshot["hello"]["status"], 0);
        assert_eq!(
            snapshot["hello"]["loginSessionId"],
            snapshot["loginSessionId"]
        );
        run.cancel.cancel();
        assert!(run.replay_snapshot().is_none());
        supervisor.stop(owner);
    }

    #[test]
    fn synthetic_event_payloads_keep_the_original_login_and_reject_ended_work() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        let supervisor = Supervisor::new();
        let proxy = ServerSessionState::new();
        let lease = supervisor.start(proxy.clone(), None);
        let run = supervisor.current().unwrap();
        run.offline.store(true, Ordering::Release);
        let binding = identity(&proxy);
        let owner = binding.work.owner().clone();
        assert!(run.identity.set(binding).is_ok());
        for event in ["HELLO", "RECONNECT", "FORCE_LOGOUT"] {
            let payload = run
                .event_payload(event, "original message", Value::Null)
                .unwrap();
            assert_eq!(payload["event"], event);
            assert_eq!(payload["loginSessionId"], serde_json::json!(owner.id()));
            assert_eq!(payload["message"], "original message");
        }
        owner.end().unwrap();
        assert!(run
            .event_payload("FORCE_LOGOUT", "late", Value::Null)
            .is_none());
        assert!(run.replay_snapshot().is_none());
        supervisor.stop(lease);
        owner.close().unwrap();
    }

    #[test]
    fn explicit_retry_rebinds_worker_but_preserves_os_owner_and_offline_fact() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        let supervisor = Supervisor::new();
        let owner = supervisor.start(ServerSessionState::new(), None);
        let old = supervisor.current().unwrap();
        supervisor.net(owner, false, false);
        old.cancel.cancel(); // Terminal stream, as after SSE_REPLACED.
        supervisor.net(owner, true, false);
        assert_eq!(supervisor.current().unwrap().lease, old.lease);
        assert_eq!(supervisor.retry(owner, false), owner);
        let next = supervisor.current().unwrap();
        assert_ne!(next.lease, old.lease);
        assert_eq!(next.owner(), owner);
        assert!(next.offline.load(Ordering::Acquire));
        assert!(!supervisor.is_current_generation(old.lease));
        assert!(supervisor.is_current_generation(next.lease));
        supervisor.stop(owner);
        assert!(!supervisor.is_current_generation(next.lease));
    }

    #[test]
    fn cache_repair_rebind_preserves_owner_and_invalidates_queued_worker_commands() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        let supervisor = Supervisor::new();
        let proxy = ServerSessionState::new();
        let owner = supervisor.start(proxy.clone(), None);
        let old = supervisor.current().unwrap();
        old.offline.store(true, Ordering::Release);
        assert!(old.identity.set(identity(&proxy)).is_ok());
        let binding = old.identity.get().unwrap();
        binding.work.owner().invalidate_database_work().unwrap();
        supervisor.refresh_binding(&old, binding.retry().unwrap());
        let current = supervisor.current().unwrap();
        assert_eq!(current.owner(), owner);
        assert_ne!(current.lease, old.lease);
        assert!(!old.active());
        assert!(!supervisor.is_current_generation(old.lease));
        assert!(supervisor.is_current_generation(current.lease));
        supervisor.stop(owner);
    }

    #[test]
    fn stale_retry_cannot_reclaim_a_successor_owner() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        let supervisor = Supervisor::new();
        let old = supervisor.start(ServerSessionState::new(), None);
        supervisor.stop(old);
        let next = supervisor.start(ServerSessionState::new(), None);
        assert_eq!(supervisor.retry(old, true), 0);
        assert_eq!(supervisor.current().unwrap().owner(), next);
        supervisor.stop(next);
    }

    #[test]
    fn stopped_run_and_stale_commands_cannot_touch_successor() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        let supervisor = Supervisor::new();
        let first = supervisor.start(ServerSessionState::new(), None);
        let old = supervisor.current().unwrap();
        supervisor.stop(first);
        assert!(!old.active());
        assert!(old.cancel.is_cancelled());
        let next = supervisor.start(ServerSessionState::new(), None);
        assert_ne!(first, next);
        supervisor.stop(first);
        supervisor.net(first, false, true);
        let run = supervisor.current().unwrap();
        assert!(run.active());
        assert!(!run.offline.load(Ordering::Acquire));
        assert!(!run.force.load(Ordering::Acquire));
        old.set_state("open");
        assert_eq!(supervisor.state(), "closed");
        assert!(old.replay().is_none());
        supervisor.stop(next);
    }
}
