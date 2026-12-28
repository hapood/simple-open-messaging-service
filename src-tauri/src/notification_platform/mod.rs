//! OS observation adapters. Platform selection stays at this boundary.
use crate::native_db::notifications::delivery::ObservedCard;

pub(crate) mod focus;

pub(crate) static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

pub(crate) fn initialize(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

// Adapters construct only the capability result their OS supports. Keep both
// outcomes in the shared contract so unsupported is distinct from an empty list.
#[allow(dead_code)]
pub(crate) enum CardObservation {
    Unsupported,
    Supported(Vec<ObservedCard>),
}

/// A per-batch delivery capability, never a process-owned notification mirror.
/// New-only platforms do not claim that OS enumeration succeeded.
pub(crate) struct DeliverySnapshot {
    observation: CardObservation,
}

impl DeliverySnapshot {
    /// Resolve a command against this batch only. Unsupported enumeration means
    /// new-only delivery: shows get fresh identities and removals have no handle.
    pub(crate) fn prepare(
        &self,
        command: crate::native_db::notifications::content::NotificationCommand,
    ) -> Vec<crate::native_db::notifications::delivery::PreparedDelivery> {
        use crate::native_db::notifications::content::NotificationCommand;
        use crate::native_db::notifications::delivery::PreparedDelivery;
        let target = match &command {
            NotificationCommand::Show(content) => content.target,
            NotificationCommand::Remove { target } => *target,
        };
        let mut matching = self.cards().iter().filter(|card| card.target == target);
        let first = matching.next();
        let removal = |card: &ObservedCard| PreparedDelivery {
            operation_id: uuid::Uuid::new_v4().to_string(),
            notification_id: Some(card.notification_id.clone()),
            previous_handle: Some(card.handle.clone()),
            command: NotificationCommand::Remove { target },
        };
        match command {
            NotificationCommand::Remove { .. } => first.into_iter()
                .chain(matching).map(removal).collect(),
            command @ NotificationCommand::Show(_) => {
                // Keep one current card for an upsert and retire the other
                // matching OS instances. All handles belong to this query only.
                let mut prepared = matching.map(removal).collect::<Vec<_>>();
                prepared.push(PreparedDelivery {
                    operation_id: uuid::Uuid::new_v4().to_string(),
                    notification_id: Some(first.map(|card| card.notification_id.clone())
                        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string())),
                    previous_handle: first.map(|card| card.handle.clone()),
                    command,
                });
                prepared
            }
        }
    }

    pub(crate) fn cards(&self) -> &[ObservedCard] {
        match &self.observation {
            CardObservation::Supported(cards) => cards,
            CardObservation::Unsupported => &[],
        }
    }

    /// Keep at most 20 cards for this login. A new show deletes the least
    /// recently presented cards that this batch is not refreshing. Platforms
    /// that cannot enumerate have no old cards to address, so their commands
    /// pass through unchanged.
    pub(crate) fn limit(
        &self,
        commands: Vec<crate::native_db::notifications::content::NotificationCommand>,
    ) -> Vec<crate::native_db::notifications::content::NotificationCommand> {
        use crate::native_db::notifications::content::NotificationCommand;
        const LIMIT: usize = 20;
        let CardObservation::Supported(cards) = &self.observation else {
            return commands;
        };
        let show_targets = commands.iter().filter_map(|command| match command {
            NotificationCommand::Show(content) => Some(content.target),
            NotificationCommand::Remove { .. } => None,
        }).collect::<std::collections::BTreeSet<_>>();
        let remove_targets = commands.iter().filter_map(|command| match command {
            NotificationCommand::Remove { target } => Some(*target),
            NotificationCommand::Show(_) => None,
        }).collect::<std::collections::BTreeSet<_>>();
        let additions = show_targets.iter().filter(|target| {
            !cards.iter().any(|card| card.target == **target)
        }).count();
        if additions == 0 {
            return commands;
        }
        let untouched = cards.iter().filter(|card| {
            !show_targets.contains(&card.target) && !remove_targets.contains(&card.target)
        }).count();
        let mut projected = show_targets.len() + untouched;
        if projected <= LIMIT {
            return commands;
        }
        let mut commands = commands;
        let mut victims = cards.iter().filter(|card| {
            !show_targets.contains(&card.target) && !remove_targets.contains(&card.target)
        }).collect::<Vec<_>>();
        victims.sort_by_key(|card| (card.posted_at_ms, card.notification_id.as_str()));
        let mut removed = remove_targets;
        for card in victims {
            if projected <= LIMIT { break; }
            if removed.insert(card.target) {
                let dropped = cards.iter().filter(|item| item.target == card.target).count();
                projected = projected.saturating_sub(dropped);
                commands.push(NotificationCommand::Remove { target: card.target });
            }
        }
        if projected <= LIMIT {
            return commands;
        }
        let mut updates = show_targets.iter().filter_map(|target| {
            let posted = cards.iter().filter(|card| card.target == *target)
                .map(|card| card.posted_at_ms).min()?;
            Some((posted, *target))
        }).collect::<Vec<_>>();
        updates.sort_by_key(|item| item.0);
        for (_, target) in updates {
            if projected <= LIMIT { break; }
            commands.retain(|command| !matches!(command,
                NotificationCommand::Show(content) if content.target == target));
            if removed.insert(target) {
                commands.push(NotificationCommand::Remove { target });
            }
            projected = projected.saturating_sub(1);
        }
        if projected <= LIMIT {
            return commands;
        }
        let mut dropping = projected - LIMIT;
        commands.retain(|command| match command {
            NotificationCommand::Show(content)
                if !cards.iter().any(|card| card.target == content.target) && dropping > 0 =>
            {
                dropping -= 1;
                false
            }
            _ => true,
        });
        commands
    }
}

/// Direct presentation cleanup. The calling lifecycle transition owns ordering
/// and must drain the old login before clearing, then admit its successor.
pub(crate) fn clear() -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        crate::notification_click::clear();
        crate::android_notifications::clear()
    }
    #[cfg(not(target_os = "android"))]
    {
        // Unit tests may run without an installed desktop host.
        #[cfg(test)]
        if APP.get().is_none() {
            crate::notification_click::clear();
            return Ok(());
        }
        let app = APP.get().ok_or("notification host not initialized")?;
        crate::desktop_notifications::clear_notifications(app, true)
    }
}

/// Close OS cards that do not belong to a newly bound login. This is not logout
/// clear: clear removes the whole presentation without reading a login id.
/// Unsupported enumeration has no cards to address. Cancellation stops the
/// captured transition and never substitutes the current account.
pub(crate) fn close_other_login_cards(
    login_session_id: &str,
    cancelled: impl Fn() -> bool,
) -> Result<(), String> {
    if cancelled() { return Err("notification cleanup aborted".into()); }
    let cards = match current_cards(APP.get())? {
        CardObservation::Unsupported => return Ok(()),
        CardObservation::Supported(cards) => cards,
    };
    let mut failures = Vec::new();
    for card in cards {
        if cancelled() { return Err("notification cleanup aborted".into()); }
        if card.login_session_id == login_session_id { continue; }
        if let Err(error) = crate::notification_click::close_notification(&card.notification_id) {
            failures.push(error);
        }
    }
    if failures.is_empty() { Ok(()) } else { Err(failures.join("; ")) }
}

pub(crate) async fn delivery_snapshot(
    login_session_id: String,
) -> Result<DeliverySnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let observation = match current_cards(APP.get())? {
            // OS payloads are decoded by the adapter. This boundary only scopes
            // the snapshot to its captured login; it does not reinterpret fields
            // or impose ordering on opaque notification instance identifiers.
            CardObservation::Supported(cards) => CardObservation::Supported(
                cards.into_iter()
                    .filter(|card| card.login_session_id == login_session_id)
                    .collect(),
            ),
            // The platform supports new delivery only. No enumeration success or
            // remembered handle is invented for update/removal operations.
            CardObservation::Unsupported => CardObservation::Unsupported,
        };
        Ok(DeliverySnapshot { observation })
    }).await.map_err(|error| format!("join notification observation: {error}"))?
}

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
mod linux;

#[cfg(target_os = "macos")]
pub(crate) use macos::{badge_refresh, permission, request_permission, open_settings};
#[cfg(target_os = "windows")]
pub(crate) use windows::{badge_refresh, permission, request_permission, open_settings};
#[cfg(target_os = "linux")]
pub(crate) use linux::{badge_refresh, permission, request_permission, open_settings};

#[cfg(target_os = "android")]
pub(crate) use android::current_cards;
#[cfg(target_os = "macos")]
pub(crate) use macos::current_cards;
#[cfg(target_os = "windows")]
pub(crate) use windows::current_cards;
#[cfg(target_os = "linux")]
pub(crate) use linux::current_cards;
