//! Native push registration — a platform capability owned by Rust.
//!
//! Kotlin reports FCM token facts (`android_runtime::pushTokenRotated`); the
//! SSE loop reports the session's server-side push slot (HELLO `push`). Rust
//! owns the session credential, compares the two, and POSTs
//! `/api/v1/devices/register` directly. The server is a passive per-session
//! store that never mutates the slot, so reconciliation needs exactly these
//! two facts. The WebView and its JS hooks are not involved.
//!
//! There is no periodic synchronization: registration runs when either fact
//! changes (token rotation, HELLO on every connect/reconnect). A failed
//! attempt logs and waits for the next trigger. `ALREADY_EXISTS` means a
//! newer login owns this installation token; registration stops for that
//! session and resumes when the session changes.

use crate::login_connection::DatabaseWork;
use crate::login_request::LoginRequest;
use serde_json::Value;
use std::sync::{Mutex, OnceLock};

/** BusinessCode.ALREADY_EXISTS — a newer session owns the installation token. */
const ALREADY_EXISTS: i64 = 10002;

struct State {
    /// Latest FCM token reported by the platform adapter.
    token: Option<String>,
    /// (server session id, server slot token) from the latest HELLO.
    server: Option<(i64, Option<String>)>,
    /// The session for which registration is terminally blocked.
    blocked_session: Option<i64>,
}

fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(State {
            token: None,
            server: None,
            blocked_session: None,
        })
    })
}

/** The registration decision derived from the current facts. */
#[derive(Debug, PartialEq)]
enum Decision {
    /// Register this token for this session.
    Register { session_id: i64, token: String },
    /// Facts already agree; nothing to do.
    Settled,
    /// Waiting for the token, the HELLO slot, or an admitted login.
    Incomplete,
    /// A newer session owns this installation token.
    Blocked,
}

fn decision(token: Option<String>, server: Option<(i64, Option<String>)>, blocked: Option<i64>) -> Decision {
    let Some(token) = token else { return Decision::Incomplete };
    let Some((session_id, slot)) = server else { return Decision::Incomplete };
    if blocked == Some(session_id) {
        return Decision::Blocked;
    }
    if slot.as_deref() == Some(token.as_str()) {
        return Decision::Settled;
    }
    Decision::Register { session_id, token }
}

/** Kotlin reported a (possibly rotated) FCM token. */
pub(crate) fn on_fcm_token(token: String) {
    let mut state = state().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    state.token = Some(token);
}

/** HELLO arrived; record the session's server-side push slot. */
pub(crate) fn on_hello(data: &Value) {
    let session_id = data
        .get("sessionId")
        .and_then(Value::as_i64)
        .filter(|id| *id > 0);
    let Some(session_id) = session_id else { return };
    let slot = data
        .get("push")
        .and_then(|push| push.get("token"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    let mut state = state().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.server.as_ref().map(|(id, _)| *id) != Some(session_id) {
        // A new session releases any terminal block from an older one.
        state.blocked_session = None;
    }
    state.server = Some((session_id, slot));
}

/** The login ended; the next login re-admits registration. */

/** Compare the facts and register when they disagree. Runs on the async
 * runtime with a captured login intent; work supersession aborts quietly. */
pub(crate) async fn reconcile(work: DatabaseWork, mut request: LoginRequest) -> Result<(), String> {
    work.assert_current().map_err(|e| e.to_string())?;
    let decision = {
        let state = state().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        decision(
            state.token.clone(),
            state.server.clone(),
            state.blocked_session,
        )
    };
    let Decision::Register { session_id, token } = decision else {
        return Ok(());
    };
    let body = serde_json::json!({
        "sessionId": session_id,
        "platform": "ANDROID",
        "token": token,
    })
    .to_string()
    .into_bytes();
    let response = request
        .post_query("/api/v1/devices/register".into(), body)
        .await?;
    work.assert_current().map_err(|e| e.to_string())?;
    let envelope: Value = serde_json::from_str(&response.body)
        .map_err(|e| format!("decode push registration envelope: {e}"))?;
    let code = envelope.get("code").and_then(Value::as_i64).unwrap_or(-1);
    if code == ALREADY_EXISTS {
        let mut state = state().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.blocked_session = Some(session_id);
        return Ok(());
    }
    if code != 0 {
        return Err(format!("push registration code {code}"));
    }
    let registered = envelope
        .get("data")
        .and_then(|data| data.get("sessionId"))
        .and_then(Value::as_i64);
    if registered != Some(session_id) {
        return Err("push registration session mismatch".into());
    }
    // The server slot now matches the reported token.
    let mut state = state().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.server.as_ref().map(|(id, _)| *id) == Some(session_id) {
        state.server = Some((session_id, Some(token)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{decision, Decision};

    #[test]
    fn waits_for_both_facts() {
        assert_eq!(decision(None, None, None), Decision::Incomplete);
        assert_eq!(
            decision(Some("t".into()), None, None),
            Decision::Incomplete
        );
        assert_eq!(
            decision(None, Some((7, None)), None),
            Decision::Incomplete
        );
    }

    #[test]
    fn settles_when_the_slot_matches() {
        assert_eq!(
            decision(Some("t".into()), Some((7, Some("t".into()))), None),
            Decision::Settled
        );
    }

    #[test]
    fn registers_on_mismatch() {
        assert_eq!(
            decision(Some("new".into()), Some((7, Some("old".into()))), None),
            Decision::Register { session_id: 7, token: "new".into() }
        );
        assert_eq!(
            decision(Some("t".into()), Some((7, None)), None),
            Decision::Register { session_id: 7, token: "t".into() }
        );
    }

    #[test]
    fn block_is_scoped_to_the_session() {
        assert_eq!(
            decision(Some("t".into()), Some((7, Some("other".into()))), Some(7)),
            Decision::Blocked
        );
        assert_eq!(
            decision(Some("t".into()), Some((8, Some("other".into()))), Some(7)),
            Decision::Register { session_id: 8, token: "t".into() }
        );
    }
}
