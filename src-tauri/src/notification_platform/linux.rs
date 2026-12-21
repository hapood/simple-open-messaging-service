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

pub(crate) fn current_cards(_: Option<&tauri::AppHandle>) -> Result<CardObservation, String> {
    Ok(CardObservation::Unsupported)
}
