use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

const LOGOUT_TIMEOUT: Duration = Duration::from_secs(10);

/// Result of one bounded revocation attempt using the coordinator's captured credential.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum LogoutOutcome {
    Revoked,
    HttpFailure { status_code: u16 },
    TransportFailure,
    TimedOut,
    TaskFailure,
}

/// One logout owns admission and its captured credential across all user-triggered attempts.
/// The coordinator retains this value on network or cleanup failure. No storage identity checks
/// are needed: the transition excludes another login until final cleanup succeeds.
#[derive(Clone, Copy, PartialEq, Eq)]
enum LogoutPhase {
    AwaitingRevocation,
    CleanupAfterRevocation,
    CleanupLocalOnly,
}

pub(crate) struct LogoutOperation {
    client: reqwest::Client,
    origin: String,
    token: String,
    transition: Option<crate::auth_lifecycle::TransitionGuard>,
    phase: LogoutPhase,
    session: Option<crate::login_session_store::LoginSessionId>,
    preparation_owner: Option<Arc<crate::login_connection::LoginConnection>>,
    cleanup_task: Option<JoinHandle<Result<(), String>>>,
}

impl LogoutOperation {
    pub(crate) fn new(
        client: reqwest::Client,
        origin: String,
        token: String,
        transition: crate::auth_lifecycle::TransitionGuard,
    ) -> Self {
        Self { client, origin, token, transition: Some(transition), phase: LogoutPhase::AwaitingRevocation,
            session: None, preparation_owner: None, cleanup_task: None }
    }

    pub(crate) async fn revoke(&mut self, cancel: &CancellationToken) -> LogoutOutcome {
        if self.transition.is_none() {
            return LogoutOutcome::TaskFailure;
        }
        match self.phase {
            LogoutPhase::CleanupLocalOnly => return LogoutOutcome::TaskFailure,
            LogoutPhase::CleanupAfterRevocation => return LogoutOutcome::Revoked,
            LogoutPhase::AwaitingRevocation => {}
        }
        let outcome = revoke_once(&self.client, &self.origin, &self.token, LOGOUT_TIMEOUT, cancel).await;
        if outcome == LogoutOutcome::Revoked {
            self.phase = LogoutPhase::CleanupAfterRevocation;
        }
        outcome
    }

    /// The caller invokes this only after success or an explicit local-only decision.
    /// Failed cleanup retains the transition and credential so the coordinator can retry cleanup.
    pub(crate) async fn finish<F>(&mut self, local_only: bool, cleanup: F) -> Result<(), String>
    where
        F: std::future::Future<Output = Result<(), String>>,
    {
        if self.transition.is_none() {
            return Ok(());
        }
        if self.phase == LogoutPhase::AwaitingRevocation {
            if !local_only {
                return Err("session revocation is unconfirmed; explicit local-only decision required".into());
            }
            self.phase = LogoutPhase::CleanupLocalOnly;
        }
        cleanup.await?;
        self.token.clear();
        self.transition.take();
        Ok(())
    }
}

async fn revoke_once(
    client: &reqwest::Client,
    origin: &str,
    token: &str,
    deadline: Duration,
    cancel: &CancellationToken,
) -> LogoutOutcome {
    let target = format!("{origin}/api/v1/auth/logout");
    // The caller owns the transport future. Timeout or caller cancellation drops it
    // before releasing the coordinator lane; no detached attempt survives a retry.
    tokio::select! {
        biased;
        _ = cancel.cancelled() => LogoutOutcome::TimedOut,
        result = tokio::time::timeout(
            deadline,
            client.post(&target)
                .header("authorization", format!("Bearer {token}"))
                .json(&serde_json::json!({}))
                .send(),
        ) => match result {
            Ok(Ok(response)) if response.status().is_success() => LogoutOutcome::Revoked,
            Ok(Ok(response)) => LogoutOutcome::HttpFailure { status_code: response.status().as_u16() },
            Ok(Err(_)) => LogoutOutcome::TransportFailure,
            Err(_) => LogoutOutcome::TimedOut,
        }
    }
}

/// Rust-owned slot for one logout. The async mutex serializes commands, not OS or lifecycle
/// callbacks; the auth transition remains owned by the stored operation between commands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LogoutStatus {
    Idle,
    AwaitingRevocation,
    AwaitingCleanup,
}

#[derive(Default)]
pub(crate) struct LogoutCoordinator {
    slot: tokio::sync::Mutex<Option<LogoutOperation>>,
    attempt_cancel: Mutex<Option<CancellationToken>>,
}

/// End admission and drain in-flight notification delivery. Called from the
/// post-decision cleanup task, never before the logout API.
fn end_and_drain_notifications(owner: &crate::login_connection::LoginConnection) -> Result<(), String> {
    owner.end().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    {
        let _drained = owner.notification_delivery_lane.blocking_lock();
    }
    Ok(())
}

impl LogoutCoordinator {
    /// Capture the credential and hold the logout transition. The login stays
    /// admitted until revocation succeeds or the user forces local cleanup.
    pub(crate) async fn begin_login_logout(
        &self,
        state: &crate::ServerSessionState,
    ) -> Result<(), String> {
        let mut current = self.slot.lock().await;
        if current.is_some() {
            return Ok(());
        }
        let transition = state.auth_lifecycle.enter(crate::auth_lifecycle::Phase::Logout)?;
        let owner = crate::native_db::active_login()?;
        let token = owner.credential().map_err(|e| e.to_string())?;
        let origin = state.routes.snapshot().active.clone();
        let origin = crate::validate_origin(&origin).ok_or("invalid logout origin")?;
        let mut operation = LogoutOperation::new(state.api_client(&origin), origin, token, transition);
        operation.session = Some(owner.id().clone());
        operation.preparation_owner = Some(owner);
        *current = Some(operation);
        Ok(())
    }

    /// End admission, clear every notification, and delete local data after revocation
    /// or an explicit local-only decision. The renderer supplies the decision, never a deletion identity.
    pub(crate) async fn finish_native(&self, app: tauri::AppHandle, local_only: bool) -> Result<(), String> {
        self.cancel_revoke();
        let mut current = self.slot.lock().await;
        let operation = current.as_mut().ok_or("no logout is in progress")?;
        let id = operation.session.clone().ok_or("logout session is missing")?;
        // Record the decision before scheduling OS work. The task handle stays in
        // the operation so a cancelled IPC waiter cannot start overlapping cleanup.
        if operation.phase == LogoutPhase::AwaitingRevocation {
            if !local_only {
                return Err("session revocation is unconfirmed; explicit local-only decision required".into());
            }
            operation.phase = LogoutPhase::CleanupLocalOnly;
        }
        if operation.cleanup_task.is_none() {
            let owner = operation.preparation_owner.clone();
            operation.cleanup_task = Some(tokio::task::spawn_blocking(move || {
                // Keep admission end and notification removal inside the retained task.
                // An abandoned IPC must not let delayed removal erase a successor login's cards.
                let preferences = crate::native_db::preferences_connection()?;
                // Record the decision before any deletion, so a process that dies next resumes
                // the local cleanup instead of restoring the ended login.
                preferences.with_database(|conn| {
                    crate::login_session_store::SessionStore::begin_cleaning(conn, &id)?;
                    Ok(())
                })?;
                if let Some(owner) = owner {
                    end_and_drain_notifications(&owner)?;
                    crate::native_db::release_login_connection(&owner)?;
                }
                #[cfg(target_os = "macos")]
                crate::desktop_badge::reset();
                crate::logout_platform::cleanup(&app, &String::from(id.clone()))?;
                // Media keys are account-scoped (the entries index lives in the account database),
                // so the directory must not survive the account switch. Best-effort: a failed
                // directory purge leaves inert bytes that the next login's index never adopts.
                let _ =
                    tauri::async_runtime::block_on(crate::media_cache::clear_account_media(&app));
                crate::media_cache::clear_owned_upload_cache(&app)?;
                crate::native_db::finish_local_cleanup(&id)
            }));
        }
        let result = operation.cleanup_task.as_mut().unwrap().await;
        operation.cleanup_task = None;
        result.map_err(|e| format!("join logout cleanup: {e}"))??;
        operation.preparation_owner = None;
        operation.finish(false, async { Ok(()) }).await?;
        *current = None;
        Ok(())
    }

    pub(crate) fn cancel_revoke(&self) {
        if let Ok(guard) = self.attempt_cancel.lock() {
            if let Some(token) = guard.as_ref() {
                token.cancel();
            }
        }
    }

    pub(crate) async fn status(&self) -> LogoutStatus {
        match self.slot.lock().await.as_ref() {
            None => LogoutStatus::Idle,
            Some(operation) if operation.phase != LogoutPhase::AwaitingRevocation => LogoutStatus::AwaitingCleanup,
            Some(_) => LogoutStatus::AwaitingRevocation,
        }
    }

    #[cfg(test)]
    pub(crate) async fn begin(&self, operation: LogoutOperation) -> Result<(), String> {
        let mut current = self.slot.lock().await;
        if current.is_some() {
            return Err("logout is already in progress".into());
        }
        *current = Some(operation);
        Ok(())
    }

    pub(crate) async fn revoke(&self) -> Result<LogoutOutcome, String> {
        let mut current = self.slot.lock().await;
        let operation = current.as_mut().ok_or("no logout is in progress")?;
        let token = CancellationToken::new();
        if let Ok(mut guard) = self.attempt_cancel.lock() {
            *guard = Some(token.clone());
        }
        let outcome = operation.revoke(&token).await;
        if let Ok(mut guard) = self.attempt_cancel.lock() {
            *guard = None;
        }
        Ok(outcome)
    }

    #[cfg(test)]
    pub(crate) async fn finish<F>(&self, local_only: bool, cleanup: F) -> Result<(), String>
    where
        F: std::future::Future<Output = Result<(), String>>,
    {
        self.cancel_revoke();
        let mut current = self.slot.lock().await;
        let operation = current.as_mut().ok_or("no logout is in progress")?;
        operation.finish(local_only, cleanup).await?;
        *current = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    async fn read_request(socket: &mut TcpStream) -> String {
        let mut request = Vec::new();
        while !request.windows(4).any(|bytes| bytes == b"\r\n\r\n") {
            let mut bytes = [0; 1024];
            let count = socket.read(&mut bytes).await.unwrap();
            assert_ne!(count, 0);
            request.extend_from_slice(&bytes[..count]);
        }
        String::from_utf8(request).unwrap()
    }

    #[tokio::test]
    async fn revocation_uses_captured_credential_without_automatic_retry() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let accept = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            let request = read_request(&mut socket).await;
            assert!(request.starts_with("POST /api/v1/auth/logout HTTP/1.1"));
            assert!(request
                .to_lowercase()
                .contains("authorization: bearer ended-token\r\n"));
            socket.write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
            assert!(
                tokio::time::timeout(Duration::from_millis(80), server.accept())
                    .await
                    .is_err()
            );
        });
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert("authorization", "Bearer successor-token".parse().unwrap());
        let client = reqwest::Client::builder()
            .default_headers(headers)
            .build()
            .unwrap();
        assert_eq!(revoke_once(&client, &origin, "ended-token", LOGOUT_TIMEOUT, &CancellationToken::new()).await,
            LogoutOutcome::HttpFailure { status_code: 503 });
        accept.await.unwrap();
    }

    #[tokio::test]
    async fn revocation_worker_holds_logout_admission_until_response() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let (received, request_received) = tokio::sync::oneshot::channel();
        let (respond, response) = tokio::sync::oneshot::channel::<()>();
        let accept = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            read_request(&mut socket).await;
            received.send(()).unwrap();
            response.await.unwrap();
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        });
        let lifecycle = Arc::new(crate::auth_lifecycle::AuthLifecycle::default());
        let transition = lifecycle.enter(crate::auth_lifecycle::Phase::Logout).unwrap();
        let coordinator = Arc::new(LogoutCoordinator::default());
        coordinator.begin(LogoutOperation::new(reqwest::Client::new(), origin, "token".into(), transition)).await.unwrap();
        let worker = coordinator.clone();
        let attempt = tokio::spawn(async move { worker.revoke().await });
        request_received.await.unwrap();
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_err());
        respond.send(()).unwrap();
        assert_eq!(attempt.await.unwrap().unwrap(), LogoutOutcome::Revoked);
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_err());
        coordinator.finish(false, async { Ok(()) }).await.unwrap();
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_ok());
        accept.await.unwrap();
    }

    #[tokio::test]
    async fn operation_retains_admission_across_failed_attempt_and_cleanup_retry() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let accept = tokio::spawn(async move {
            for status in ["503 Service Unavailable", "200 OK"] {
                let (mut socket, _) = server.accept().await.unwrap();
                let request = read_request(&mut socket).await;
                assert!(request.to_lowercase().contains("authorization: bearer retained-token"));
                socket.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
            }
        });
        let lifecycle = Arc::new(crate::auth_lifecycle::AuthLifecycle::default());
        let mut operation = LogoutOperation::new(
            reqwest::Client::new(), origin, "retained-token".into(),
            lifecycle.enter(crate::auth_lifecycle::Phase::Logout).unwrap(),
        );
        let token = CancellationToken::new();
        assert_eq!(operation.revoke(&token).await, LogoutOutcome::HttpFailure { status_code: 503 });
        assert!(operation.finish(false, async { panic!("unconfirmed logout must not clean up") }).await.is_err());
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_err());
        // The second request is issued by an explicit coordinator call, never automatically.
        assert_eq!(operation.revoke(&token).await, LogoutOutcome::Revoked);
        // Confirmed revocation is remembered: repeated commands must not send another request.
        assert_eq!(operation.revoke(&token).await, LogoutOutcome::Revoked);
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_err());
        assert!(operation.finish(false, async { Err("storage unavailable".into()) }).await.is_err());
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_err());
        assert_eq!(operation.token, "retained-token");
        operation.finish(false, async { Ok(()) }).await.unwrap();
        assert!(operation.token.is_empty());
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_ok());
        accept.await.unwrap();
    }

    #[tokio::test]
    async fn coordinator_retains_operation_after_a_cleanup_waiter_is_cancelled() {
        let lifecycle = Arc::new(crate::auth_lifecycle::AuthLifecycle::default());
        let coordinator = Arc::new(LogoutCoordinator::default());
        coordinator.begin(LogoutOperation::new(
            reqwest::Client::new(), "http://127.0.0.1".into(), "token".into(),
            lifecycle.enter(crate::auth_lifecycle::Phase::Logout).unwrap(),
        )).await.unwrap();
        let (started, ready) = tokio::sync::oneshot::channel();
        let waiting = coordinator.clone();
        let worker = tokio::spawn(async move {
            waiting.finish(true, async {
                started.send(()).unwrap();
                std::future::pending::<Result<(), String>>().await
            }).await
        });
        ready.await.unwrap();
        worker.abort();
        assert!(worker.await.unwrap_err().is_cancelled());
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_err());
        // Cancellation did not drop the stored operation or relinquish logout admission.
        coordinator.finish(true, async { Ok(()) }).await.unwrap();
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_ok());
        assert!(coordinator.revoke().await.is_err());
    }

    #[tokio::test]
    async fn cancelling_a_revocation_closes_transport_and_retains_logout_admission() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let (received, ready) = tokio::sync::oneshot::channel();
        let accept = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            read_request(&mut socket).await;
            received.send(()).unwrap();
            let mut remaining = Vec::new();
            tokio::time::timeout(Duration::from_secs(2), socket.read_to_end(&mut remaining))
                .await.expect("cancelled request must close transport").unwrap();
        });
        let lifecycle = Arc::new(crate::auth_lifecycle::AuthLifecycle::default());
        let coordinator = Arc::new(LogoutCoordinator::default());
        coordinator.begin(LogoutOperation::new(
            reqwest::Client::new(), origin, "token".into(),
            lifecycle.enter(crate::auth_lifecycle::Phase::Logout).unwrap(),
        )).await.unwrap();
        let waiting = coordinator.clone();
        let worker = tokio::spawn(async move { waiting.revoke().await });
        ready.await.unwrap();
        worker.abort();
        assert!(worker.await.unwrap_err().is_cancelled());
        accept.await.unwrap();
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_err());
        coordinator.finish(true, async { Ok(()) }).await.unwrap();
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_ok());
    }

    #[tokio::test]
    async fn app_state_clones_share_logout_admission_and_status() {
        let state = crate::ServerSessionState::new();
        let recreated = state.clone();
        assert_eq!(state.logout.status().await, LogoutStatus::Idle);
        state.logout.begin(LogoutOperation::new(
            reqwest::Client::new(), "http://127.0.0.1".into(), "token".into(),
            state.auth_lifecycle.enter(crate::auth_lifecycle::Phase::Logout).unwrap(),
        )).await.unwrap();
        drop(state);
        assert_eq!(recreated.logout.status().await, LogoutStatus::AwaitingRevocation);
        assert!(recreated.auth_lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_err());
        recreated.logout.finish(true, async { Ok(()) }).await.unwrap();
        assert_eq!(recreated.logout.status().await, LogoutStatus::Idle);
        assert!(recreated.auth_lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_ok());
    }

    #[tokio::test]
    async fn idle_coordinator_rejects_commands_without_running_cleanup() {
        let coordinator = LogoutCoordinator::default();
        assert_eq!(coordinator.status().await, LogoutStatus::Idle);
        assert_eq!(coordinator.revoke().await.unwrap_err(), "no logout is in progress");
        assert!(coordinator.finish(true, async {
            panic!("idle coordinator must not invoke cleanup")
        }).await.is_err());
        assert_eq!(coordinator.status().await, LogoutStatus::Idle);
    }

    #[test]
    fn status_projection_has_no_credential_or_operation_identifier() {
        assert_eq!(serde_json::to_string(&LogoutStatus::Idle).unwrap(), "\"idle\"");
        assert_eq!(serde_json::to_string(&LogoutStatus::AwaitingRevocation).unwrap(), "\"awaitingRevocation\"");
        assert_eq!(serde_json::to_string(&LogoutStatus::AwaitingCleanup).unwrap(), "\"awaitingCleanup\"");
    }

    #[tokio::test]
    async fn local_only_decision_survives_failed_cleanup_without_another_prompt() {
        let lifecycle = Arc::new(crate::auth_lifecycle::AuthLifecycle::default());
        let coordinator = LogoutCoordinator::default();
        coordinator.begin(LogoutOperation::new(
            reqwest::Client::new(), "http://127.0.0.1".into(), "token".into(),
            lifecycle.enter(crate::auth_lifecycle::Phase::Logout).unwrap(),
        )).await.unwrap();
        assert!(coordinator.finish(true, async { Err("keyring locked".into()) }).await.is_err());
        assert_eq!(coordinator.status().await, LogoutStatus::AwaitingCleanup);
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_err());
        assert_eq!(coordinator.revoke().await.unwrap(), LogoutOutcome::TaskFailure);
        // The decision is already owned by Rust. Retrying cleanup need not authorize it again.
        coordinator.finish(false, async { Ok(()) }).await.unwrap();
        assert_eq!(coordinator.status().await, LogoutStatus::Idle);
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_ok());
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn logout_ends_admission_before_waiting_for_notification_delivery() {
        let id = crate::login_session_store::LoginSessionId::try_from(uuid::Uuid::new_v4().to_string()).unwrap();
        let owner = crate::login_connection::LoginConnection::preparing(
            id, rusqlite::Connection::open_in_memory().unwrap(),
        );
        owner.begin_activation().unwrap().commit("token".into()).unwrap();
        let in_flight = owner.notification_delivery_lane.lock().await;
        let waiting_owner = owner.clone();
        let mut preparation = tokio::task::spawn_blocking(move || end_and_drain_notifications(&waiting_owner));
        tokio::time::timeout(Duration::from_secs(2), owner.cancellation().cancelled()).await.unwrap();
        assert!(owner.capture_database_work().is_err());
        assert!(tokio::time::timeout(Duration::from_millis(20), &mut preparation).await.is_err());
        drop(in_flight);
        tokio::time::timeout(Duration::from_secs(2), preparation).await.unwrap().unwrap().unwrap();
    }

    #[tokio::test]
    async fn successful_revocation_returns_an_explicit_outcome() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let accept = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            read_request(&mut socket).await;
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        });
        assert_eq!(revoke_once(&reqwest::Client::new(), &origin, "ended", LOGOUT_TIMEOUT, &CancellationToken::new()).await, LogoutOutcome::Revoked);
        accept.await.unwrap();
    }

    #[tokio::test]
    async fn deadline_cancels_a_connected_but_silent_transport() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let accept = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            read_request(&mut socket).await;
            let mut remaining = Vec::new();
            tokio::time::timeout(Duration::from_secs(2), socket.read_to_end(&mut remaining))
                .await
                .expect("timed-out request must close its socket")
                .unwrap();
        });
        let client = reqwest::Client::new();
        let cancel = CancellationToken::new();
        let attempt = revoke_once(&client, &origin, "ended", Duration::from_millis(100), &cancel);
        assert_eq!(tokio::time::timeout(Duration::from_secs(2), attempt)
            .await
            .unwrap(), LogoutOutcome::TimedOut);
        accept.await.unwrap();
    }

    #[tokio::test]
    async fn explicit_revoke_cancellation_interrupts_inflight_attempt_for_local_cleanup() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let (received, ready) = tokio::sync::oneshot::channel();
        let accept = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            read_request(&mut socket).await;
            received.send(()).unwrap();
            let mut remaining = Vec::new();
            tokio::time::timeout(Duration::from_secs(2), socket.read_to_end(&mut remaining))
                .await
                .expect("cancelled revoke must close transport immediately")
                .unwrap();
        });
        let lifecycle = Arc::new(crate::auth_lifecycle::AuthLifecycle::default());
        let coordinator = Arc::new(LogoutCoordinator::default());
        coordinator.begin(LogoutOperation::new(
            reqwest::Client::new(), origin, "token".into(),
            lifecycle.enter(crate::auth_lifecycle::Phase::Logout).unwrap(),
        )).await.unwrap();
        let waiting = coordinator.clone();
        let worker = tokio::spawn(async move { waiting.revoke().await });
        ready.await.unwrap();
        coordinator.cancel_revoke();
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(2), worker).await.unwrap().unwrap().unwrap(),
            LogoutOutcome::TimedOut,
        );
        accept.await.unwrap();
        coordinator.finish(true, async { Ok(()) }).await.unwrap();
        assert!(lifecycle.enter(crate::auth_lifecycle::Phase::Login).is_ok());
    }
}
