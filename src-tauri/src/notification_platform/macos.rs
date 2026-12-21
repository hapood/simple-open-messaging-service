use super::CardObservation;
use crate::desktop_notifications::{macos_platform, DesktopNotificationPermission};

pub(crate) async fn badge_refresh(app: tauri::AppHandle, session_uuid: String, user_id: i64) -> Result<(), String> {
    crate::desktop_badge::refresh(app, session_uuid, user_id).await
}

pub(crate) async fn permission() -> Result<DesktopNotificationPermission, String> {
    macos_platform::permission().await
}

pub(crate) async fn request_permission() -> Result<DesktopNotificationPermission, String> {
    // A denial is a permission state, not a transport failure.
    let result = macos_platform::authorize().await;
    let permission = macos_platform::permission().await?;
    if permission == DesktopNotificationPermission::Denied {
        return Ok(permission);
    }
    result?;
    Ok(permission)
}

pub(crate) fn open_settings(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    // The webview cannot supply a URL to this operation.
    app.opener().open_url(
        "x-apple.systempreferences:com.apple.preference.notifications",
        None::<&str>,
    ).map_err(|error| error.to_string())
}

pub(crate) fn current_cards(_: Option<&tauri::AppHandle>) -> Result<CardObservation, String> {
    crate::desktop_notifications::macos_platform::current_cards().map(CardObservation::Supported)
}
