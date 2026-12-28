//! One in-flight notification click. No queue, persistence, retry, or click identity.
use crate::native_db::notifications::opening::NotificationClickIntent;
#[cfg(any(desktop, test))]
use crate::native_db::notifications::NotificationTarget;
use tauri::Manager;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

const TIMEOUT: Duration = Duration::from_secs(30);

struct Flight {
    intent: NotificationClickIntent,
    cancel: CancellationToken,
    injected: bool,
}

fn flight() -> &'static Mutex<Option<Flight>> {
    static FLIGHT: OnceLock<Mutex<Option<Flight>>> = OnceLock::new();
    FLIGHT.get_or_init(|| Mutex::new(None))
}

fn attached() -> &'static std::sync::atomic::AtomicBool {
    static ATTACHED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    &ATTACHED
}

fn home_ready_login() -> &'static Mutex<Option<String>> {
    static READY: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    READY.get_or_init(|| Mutex::new(None))
}

/// Replace any current click. The previous flight is cancelled and does not close a card.
pub(crate) fn offer(intent: NotificationClickIntent) {
    let Ok(owner) = crate::native_db::active_login() else { return };
    if intent.login_session_id != String::from(owner.id().clone()) { return; }
    let cancel = CancellationToken::new();
    let owner_cancel = owner.cancellation();
    if let Ok(mut current) = flight().lock() {
        if let Some(previous) = current.replace(Flight {
            intent: intent.clone(),
            cancel: cancel.clone(),
            injected: false,
        }) {
            previous.cancel.cancel();
        }
    }
    inject_if_ready();
    let watched = intent.clone();
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            _ = cancel.cancelled() => {}
            _ = owner_cancel.cancelled() => { clear_if_current(&watched); }
            _ = tokio::time::sleep(TIMEOUT) => { clear_if_current(&watched); }
        }
    });
}

/// The page installed its click hook. Injection still waits for that login's Home.
pub(crate) fn page_attached() {
    attached().store(true, std::sync::atomic::Ordering::Release);
    inject_if_ready();
}

/// Home for the captured login can receive a click. A superseded login is not ready.
#[tauri::command]
pub(crate) fn notification_home_ready(login_session_id: String) -> Result<(), String> {
    let owner = crate::native_db::active_login()?;
    owner.assert_active().map_err(|error| error.to_string())?;
    if login_session_id != String::from(owner.id().clone()) || owner.cancellation().is_cancelled() {
        return Err("notification home ready for a superseded login".into());
    }
    *home_ready_login().lock().map_err(|_| "notification home ready poisoned")? = Some(login_session_id);
    inject_if_ready();
    Ok(())
}

/// The captured login's Home has ended. A later login's readiness is left intact.
#[tauri::command]
pub(crate) fn notification_home_released(login_session_id: String) -> Result<(), String> {
    let mut ready = home_ready_login().lock().map_err(|_| "notification home ready poisoned")?;
    if ready.as_deref() == Some(login_session_id.as_str()) {
        *ready = None;
    }
    Ok(())
}

fn inject_if_ready() {
    if !attached().load(std::sync::atomic::Ordering::Acquire) { return; }
    let ready = home_ready_login().lock().ok().and_then(|slot| slot.clone());
    let Ok(mut current) = flight().lock() else { return; };
    let Some(active) = current.as_mut() else { return; };
    if ready.as_deref() != Some(active.intent.login_session_id.as_str()) || active.injected {
        return;
    }
    active.injected = true;
    let intent = active.intent.clone();
    drop(current);
    inject(&intent);
}

/// Close the OS card only when this flight is still the active one.
pub(crate) fn consumed(login_session_id: String, notification_id: String) -> Result<(), String> {
    let owner = crate::native_db::active_login()?;
    if login_session_id != String::from(owner.id().clone()) { return Ok(()); }
    let mut current = flight().lock().map_err(|_| "notification click poisoned")?;
    let matches = current.as_ref().is_some_and(|active| {
        active.intent.login_session_id == login_session_id
            && active.intent.notification_id == notification_id
    });
    if !matches { return Ok(()); }
    let active = current.take().expect("matched click flight");
    active.cancel.cancel();
    close_card(&active.intent)
}

#[tauri::command]
pub(crate) fn notification_click_attached() {
    page_attached();
}

#[tauri::command]
pub(crate) fn notification_click_consumed(
    login_session_id: String,
    notification_id: String,
) -> Result<(), String> {
    consumed(login_session_id, notification_id)
}

/// Clear login-owned click state. The page hook outlives the login and remains attached;
/// the next login must still publish its own Home readiness before delivery resumes.
pub(crate) fn clear() {
    if let Ok(mut ready) = home_ready_login().lock() {
        *ready = None;
    }
    if let Ok(mut current) = flight().lock() {
        if let Some(active) = current.take() {
            active.cancel.cancel();
        }
    }
}

#[cfg(test)]
mod lifecycle_tests {
    use super::*;

    #[test]
    fn login_cleanup_preserves_page_attachment_but_retires_click_and_home() {
        let previous_attached = attached().swap(true, std::sync::atomic::Ordering::AcqRel);
        let cancel = CancellationToken::new();
        *home_ready_login().lock().unwrap() = Some("ended-login".into());
        *flight().lock().unwrap() = Some(Flight {
            intent: NotificationClickIntent {
                login_session_id: "ended-login".into(),
                notification_id: "card".into(),
                target: NotificationTarget::FriendRequests {},
                latest_seq: None,
            },
            cancel: cancel.clone(),
            injected: false,
        });

        clear();

        assert!(attached().load(std::sync::atomic::Ordering::Acquire));
        assert!(home_ready_login().lock().unwrap().is_none());
        assert!(flight().lock().unwrap().is_none());
        assert!(cancel.is_cancelled());
        clear();
        assert!(attached().load(std::sync::atomic::Ordering::Acquire));
        attached().store(previous_attached, std::sync::atomic::Ordering::Release);
    }
}

fn clear_if_current(intent: &NotificationClickIntent) {
    if let Ok(mut current) = flight().lock() {
        if current.as_ref().is_some_and(|active| {
            active.intent.login_session_id == intent.login_session_id
                && active.intent.notification_id == intent.notification_id
        }) {
            current.take();
        }
    }
}

fn inject(intent: &NotificationClickIntent) {
    let Ok(payload) = serde_json::to_string(intent) else { return };
    let quoted = serde_json::to_string(&payload).unwrap_or_default();
    let script = format!("window.__SOMS_NOTIFICATION_OPEN__ && window.__SOMS_NOTIFICATION_OPEN__({quoted})");
    if let Some(app) = crate::notification_platform::APP.get() {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.eval(script.clone());
            #[cfg(desktop)]
            {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            return;
        }
    }
    #[cfg(target_os = "android")]
    crate::android_notifications::inject_click(&script);
}

fn close_card(intent: &NotificationClickIntent) -> Result<(), String> {
    close_notification(&intent.notification_id)
}

pub(crate) fn close_notification(notification_id: &str) -> Result<(), String> {
    #[cfg(target_os = "android")]
    { return crate::android_notifications::close_card(notification_id); }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        let intent = NotificationClickIntent {
            login_session_id: String::new(),
            notification_id: notification_id.to_owned(),
            target: NotificationTarget::FriendRequests {},
            latest_seq: None,
        };
        return crate::desktop_notifications::close_clicked_card(&intent);
    }
    #[cfg(not(any(target_os = "android", target_os = "linux", target_os = "macos", target_os = "windows")))]
    { let _ = notification_id; Ok(()) }
}
