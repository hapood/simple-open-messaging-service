use super::CardObservation;
use crate::desktop_notifications::DesktopNotificationPermission;

pub(crate) async fn badge_refresh(_: tauri::AppHandle, _: String, _: i64) -> Result<(), String> {
    Ok(())
}

pub(crate) async fn permission() -> Result<DesktopNotificationPermission, String> {
    Ok(DesktopNotificationPermission::Unsupported)
}

pub(crate) async fn request_permission() -> Result<DesktopNotificationPermission, String> {
    Ok(DesktopNotificationPermission::Unsupported)
}

pub(crate) fn open_settings(_: tauri::AppHandle) -> Result<(), String> {
    Err("notification settings are not supported on this platform".into())
}

pub(crate) fn current_cards(app: Option<&tauri::AppHandle>) -> Result<CardObservation, String> {
    let app = app.ok_or("Windows notification observation requires an app handle")?;
    crate::desktop_notifications::current_windows_cards(app).map(CardObservation::Supported)
}
