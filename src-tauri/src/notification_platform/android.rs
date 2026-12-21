use super::CardObservation;

pub(crate) fn current_cards(_: Option<&tauri::AppHandle>) -> Result<CardObservation, String> {
    crate::android_notifications::current_cards().map(CardObservation::Supported)
}
