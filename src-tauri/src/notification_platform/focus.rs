//! One-shot Chatbox observations. Only outstanding reply channels are retained.
use crate::login_connection::DatabaseWork;
use crate::native_db::notifications::content::{Focus, PresentationFacts};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tauri::Emitter;
use tokio::sync::oneshot;
use tokio::time::{Duration, Instant};

const TIMEOUT: Duration = Duration::from_millis(500);

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Query {
    request_id: String,
    session_uuid: String,
}

struct Pending {
    session_uuid: String,
    deadline: Instant,
    sender: oneshot::Sender<Option<i32>>,
}

static PENDING: LazyLock<Mutex<HashMap<String, Pending>>> = LazyLock::new(Default::default);

struct Registration(String);

impl Drop for Registration {
    fn drop(&mut self) {
        if let Ok(mut pending) = PENDING.lock() {
            pending.remove(&self.0);
        }
    }
}

#[tauri::command]
pub(crate) fn notification_focus_reply(
    request_id: String,
    session_uuid: String,
    thread_id: Option<i32>,
) {
    if thread_id.is_some_and(|id| id <= 0) {
        return;
    }
    let Ok(mut pending) = PENDING.lock() else {
        return;
    };
    let Some(entry) = pending.get(&request_id) else {
        return;
    };
    if entry.session_uuid != session_uuid || Instant::now() >= entry.deadline {
        return;
    }
    if let Some(entry) = pending.remove(&request_id) {
        let _ = entry.sender.send(thread_id);
    }
}

async fn query(session_uuid: String, emit: impl FnOnce(Query) -> bool) -> Focus {
    let request_id = uuid::Uuid::new_v4().to_string();
    let deadline = Instant::now() + TIMEOUT;
    let (sender, receiver) = oneshot::channel();
    let _registration = Registration(request_id.clone());
    let entry = Pending {
        session_uuid: session_uuid.clone(),
        deadline,
        sender,
    };
    if let Ok(mut pending) = PENDING.lock() {
        pending.insert(request_id.clone(), entry);
    } else {
        return Focus::Unknown;
    }
    if !emit(Query {
        request_id,
        session_uuid,
    }) {
        return Focus::Unknown;
    }
    match tokio::time::timeout_at(deadline, receiver).await {
        Ok(Ok(Some(id))) => Focus::Thread(id),
        Ok(Ok(None)) => Focus::None,
        _ => Focus::Unknown,
    }
}

pub(crate) async fn observe(
    work: &DatabaseWork,
    facts: impl Fn() -> Result<PresentationFacts, String>,
) -> Result<Focus, String> {
    work.assert_current().map_err(|e| e.to_string())?;
    let foreground = move || facts().map(|state| state.visible && state.focused);
    match foreground() {
        Ok(false) => return Ok(Focus::None),
        Err(_) => return Ok(Focus::Unknown),
        Ok(true) => {}
    }
    let cancellation = work.cancellation();
    let reply = tokio::select! {
        _ = cancellation.cancelled() => Focus::Unknown,
        result = query(work.owner().id().to_string(), |payload| {
            super::APP.get().is_some_and(|app| app.emit("notification-focus-query", payload).is_ok())
        }) => result,
    };
    work.assert_current().map_err(|e| e.to_string())?;
    // A Chatbox is no longer focused if the host lost focus during the round trip.
    Ok(match foreground() {
        Ok(true) => reply,
        Ok(false) => Focus::None,
        Err(_) => Focus::Unknown,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn focus_reply_is_scoped_to_one_query_and_login() {
        let observed = query("login".into(), |q| {
            let wire = serde_json::to_value(&q).unwrap();
            assert_eq!(wire["requestId"], q.request_id);
            assert_eq!(wire["sessionUuid"], "login");
            notification_focus_reply("wrong".into(), q.session_uuid.clone(), Some(1));
            notification_focus_reply(q.request_id.clone(), "wrong".into(), Some(2));
            notification_focus_reply(q.request_id.clone(), q.session_uuid.clone(), Some(-1));
            notification_focus_reply(q.request_id.clone(), q.session_uuid.clone(), Some(7));
            notification_focus_reply(q.request_id, q.session_uuid, Some(8));
            true
        })
        .await;
        assert_eq!(observed, Focus::Thread(7));
        let empty = query("login".into(), |q| {
            notification_focus_reply(q.request_id, q.session_uuid, None);
            true
        })
        .await;
        assert_eq!(empty, Focus::None);
    }

    #[tokio::test(start_paused = true)]
    async fn focus_timeout_and_emit_failure_leave_no_pending_query() {
        for emitted in [false, true] {
            let start = Instant::now();
            let mut id = String::new();
            let result = query("login".into(), |q| {
                id = q.request_id;
                emitted
            })
            .await;
            assert_eq!(result, Focus::Unknown);
            assert_eq!(
                start.elapsed(),
                if emitted {
                    Duration::from_millis(500)
                } else {
                    Duration::ZERO
                }
            );
            assert!(!PENDING.lock().unwrap().contains_key(&id));
        }
    }
}
