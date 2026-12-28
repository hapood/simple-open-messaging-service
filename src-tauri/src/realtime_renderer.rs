//! One renderer per native host. A renderer is a subscriber, never the transport owner.
use super::{login_event_payload, runtime, RendererEvent, Run};
use crate::login_session_store::LoginSessionId;
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::Emitter;

// Serialize subscription changes, snapshot mutation and enqueueing. Only the receiver
// touches Tauri; neither the supervisor nor the publication lock spans platform calls.
static RENDERER: Mutex<Option<Attachment>> = Mutex::new(None);

struct Attachment {
    login: LoginSessionId,
    id: String,
    sender: tokio::sync::mpsc::UnboundedSender<Delivery>,
}

struct Delivery {
    envelope: Value,
    work: Option<crate::login_connection::DatabaseWork>,
}

impl Attachment {
    fn matches(&self, login: &LoginSessionId, id: &str) -> bool {
        &self.login == login && self.id == id
    }

    fn send(
        &self,
        login: &LoginSessionId,
        output: &RendererEvent,
        work: Option<&crate::login_connection::DatabaseWork>,
    ) {
        if &self.login != login {
            return;
        }
        let mut envelope = match output {
            RendererEvent::Event(message) => {
                if message.get("loginSessionId") != Some(&json!(login)) {
                    return;
                }
                let mut event = message.clone();
                event["kind"] = json!("event");
                event
            }
            RendererEvent::State(state) => json!({"kind":"state", "state":state}),
            RendererEvent::ReconnectIn(ms) => json!({"kind":"reconnect-in", "milliseconds":ms}),
            RendererEvent::Reconnect => json!({"kind":"reconnect"}),
            RendererEvent::ForceLogout(reason) => json!({"kind":"force-logout", "reason":reason}),
        };
        envelope["attachmentId"] = json!(self.id);
        if !matches!(output, RendererEvent::Event(_)) {
            envelope["loginSessionId"] = json!(login);
        }
        // Android may have already torn down the login by the time the renderer handles logout.
        let work = if matches!(output, RendererEvent::ForceLogout(_)) {
            None
        } else {
            work.cloned()
        };
        let _ = self.sender.send(Delivery { envelope, work });
    }

    fn seed(&self, run: Option<&Run>) {
        let run = run.filter(|r| r.belongs_to(&self.login));
        if let Some(run) = run {
            if let Some(logout) = run.forced_logout.lock().unwrap().as_ref() {
                self.send(&self.login, &RendererEvent::State("closed".into()), None);
                self.send(&self.login, logout, None);
                return;
            }
        }
        let run = run.filter(|r| r.authenticated());
        let state = run.map_or_else(|| "closed".into(), |r| r.state.lock().unwrap().clone());
        let work = run.and_then(|r| r.identity.get()).map(|i| &i.work);
        self.send(&self.login, &RendererEvent::State(state), work);
        if let Some(data) = run.and_then(Run::replay) {
            self.send(
                &self.login,
                &RendererEvent::Event(login_event_payload(
                    &self.login,
                    "HELLO",
                    "retained hello",
                    data,
                )),
                work,
            );
        }
    }
}

pub(super) fn publish(run: &Run, output: &RendererEvent) {
    let slot = RENDERER.lock().unwrap();
    if !run.transport_active() {
        return;
    }
    if let RendererEvent::State(state) = output {
        *run.state.lock().unwrap() = state.clone();
    }
    let Some(identity) = run.identity.get() else {
        return;
    };
    if !run.authenticated() {
        return;
    }
    if let RendererEvent::ForceLogout(reason) = output {
        *run.forced_logout.lock().unwrap() = Some(RendererEvent::ForceLogout(reason.clone()));
        *run.hello.lock().unwrap() = None;
    }
    if let RendererEvent::Event(v) = output {
        if v["event"] == "HELLO" {
            *run.hello.lock().unwrap() = Some(v["data"].clone());
        }
    }
    if let Some(target) = slot.as_ref() {
        target.send(identity.work.owner().id(), output, Some(&identity.work));
    }
}

pub(super) fn completion(
    events: &super::NativeEvents,
    payload: impl serde::Serialize,
) -> Result<(), String> {
    let slot = RENDERER.lock().unwrap();
    if let (Some(target), Some(work)) = (slot.as_ref(), &events.work) {
        if let Some(value) = events.prepare_payload(payload)? {
            target.send(work.owner().id(), &RendererEvent::Event(value), Some(work));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshots_and_live_events_share_one_login_scoped_queue() {
        let login = LoginSessionId::new();
        let id = uuid::Uuid::new_v4().to_string();
        let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
        let target = Attachment {
            login: login.clone(),
            id: id.clone(),
            sender,
        };
        assert!(target.matches(&login, &id));
        assert!(!target.matches(&login, "previous"));
        let other = LoginSessionId::new();
        assert!(!target.matches(&other, &id));
        target.seed(None);
        target.send(&other, &RendererEvent::State("open".into()), None);
        target.send(&login, &RendererEvent::Event(json!({"event":"TEST"})), None);
        target.send(
            &login,
            &RendererEvent::Event(json!({"event":"TEST","loginSessionId":other})),
            None,
        );
        target.send(
            &login,
            &RendererEvent::Event(login_event_payload(
                &login,
                "HELLO",
                "",
                json!({"userId":1}),
            )),
            None,
        );
        target.send(&login, &RendererEvent::ReconnectIn(123), None);
        target.send(&login, &RendererEvent::Reconnect, None);
        target.send(
            &login,
            &RendererEvent::ForceLogout(Some("revoked".into())),
            None,
        );
        for mut expected in [
            json!({"kind":"state","state":"closed"}),
            json!({"kind":"event","event":"HELLO","status":0,"message":"","data":{"userId":1}}),
            json!({"kind":"reconnect-in","milliseconds":123}),
            json!({"kind":"reconnect"}),
            json!({"kind":"force-logout","reason":"revoked"}),
        ] {
            expected["loginSessionId"] = json!(login);
            expected["attachmentId"] = json!(id);
            assert_eq!(receiver.try_recv().unwrap().envelope, expected);
        }
        assert!(receiver.try_recv().is_err());
    }
}

#[tauri::command]
pub(crate) fn realtime_attach(
    app: tauri::AppHandle,
    login_session_id: LoginSessionId,
    attachment_id: String,
) -> Result<(), String> {
    uuid::Uuid::parse_str(&attachment_id).map_err(|_| "invalid attachment UUID")?;
    let work = crate::native_db::capture_database_work()?;
    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
    let target = Attachment {
        login: login_session_id,
        id: attachment_id,
        sender,
    };
    {
        let mut slot = RENDERER.lock().unwrap();
        if work.owner().id() != &target.login || work.assert_current().is_err() {
            return Err("stale realtime login".into());
        }
        target.seed(runtime().current().as_deref());
        *slot = Some(target);
    }
    tauri::async_runtime::spawn(async move {
        while let Some(Delivery { envelope, work }) = receiver.recv().await {
            if receiver.is_closed() {
                break;
            }
            if work.is_some_and(|w| w.assert_current().is_err()) {
                continue;
            }
            let _ = app.emit("soms-realtime", envelope);
        }
    });
    Ok(())
}

#[tauri::command]
pub(crate) fn realtime_detach(login_session_id: LoginSessionId, attachment_id: String) {
    let mut slot = RENDERER.lock().unwrap();
    if slot
        .as_ref()
        .is_some_and(|t| t.matches(&login_session_id, &attachment_id))
    {
        *slot = None;
    }
}

fn control(login: LoginSessionId, id: String, online: Option<bool>) {
    let slot = RENDERER.lock().unwrap();
    if !slot.as_ref().is_some_and(|t| t.matches(&login, &id)) {
        return;
    }
    let Some(run) = runtime().current().filter(|r| r.belongs_to(&login)) else {
        return;
    };
    if let Some(online) = online {
        if run.active() {
            run.offline
                .store(!online, std::sync::atomic::Ordering::Release);
            run.wake.notify_one();
        }
    } else {
        runtime().retry_run(&run, run.owner(), false);
    }
}

#[tauri::command]
pub(crate) fn realtime_retry(login_session_id: LoginSessionId, attachment_id: String) {
    control(login_session_id, attachment_id, None);
}

#[cfg(desktop)]
#[tauri::command]
pub(crate) fn realtime_network(
    login_session_id: LoginSessionId,
    attachment_id: String,
    online: bool,
) {
    control(login_session_id, attachment_id, Some(online));
}
