use crate::native_db::notifications::{NotificationTarget, opening::{NotificationOpening, NotificationClickIntent}};
use crate::native_db::notifications::delivery::{DeliveryResult, PlatformHandle};

/// Adapter failures carry an explicit execution boundary, never a message prefix.
#[derive(Debug)]
pub(super) enum ExecutionFailure {
    NotExecuted(String),
    Rejected(String),
    Uncertain(String),
}

impl From<String> for ExecutionFailure {
    fn from(error: String) -> Self {
        Self::NotExecuted(error)
    }
}

impl From<&str> for ExecutionFailure {
    fn from(error: &str) -> Self {
        Self::NotExecuted(error.into())
    }
}

impl std::fmt::Display for ExecutionFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotExecuted(error) | Self::Rejected(error) | Self::Uncertain(error) => {
                error.fmt(f)
            }
        }
    }
}

impl ExecutionFailure {
    fn into_result(self) -> DeliveryResult {
        log::warn!("notification execution failed: {self}");
        match self {
            Self::NotExecuted(_) => DeliveryResult::NotExecuted,
            Self::Rejected(_) => DeliveryResult::Rejected,
            Self::Uncertain(_) => DeliveryResult::Uncertain,
        }
    }
}

#[cfg(target_os = "macos")]
#[path = "macos_notifications.rs"]
pub(crate) mod macos_platform;

#[cfg(target_os = "linux")]
#[path = "linux_notification_registry.rs"]
mod linux_registry;


#[cfg(any(target_os = "windows", test))]
fn parse_activation(url: &str) -> Option<(NotificationOpening, String, String)> {
    let (url, login_session_id) = url.rsplit_once("&loginSessionId=")?;
    let session = uuid::Uuid::parse_str(login_session_id).ok()?;
    if session.to_string() != login_session_id { return None; }
    let path = url.strip_prefix("soms-notification://")?;
    let (key, tail) = path.split_once("/card/")?;
    let target = NotificationTarget::from_key(key)?;
    let (instance, query) = tail.split_once('?').unwrap_or((tail, ""));
    let latest_seq = match query.split('&').find_map(|part| part.strip_prefix("latestSeq=")) {
        Some(seq) => {
            let value = seq.parse::<i32>().ok()?;
            if value.to_string() != seq { return None; }
            Some(value)
        }
        None => None,
    };
    let opening = NotificationOpening::new(target, latest_seq)?;
    let uuid = uuid::Uuid::parse_str(instance).ok()?;
    (instance == uuid.to_string()).then(|| (opening, instance.to_owned(), login_session_id.to_owned()))
}

#[cfg(any(target_os = "windows", test))]
fn activation_url(opening: NotificationOpening, instance: &str, login_session_id: &str, posted_at_ms: i64) -> String {
    let mut url = format!("soms-notification://{}/card/{instance}?postedAt={posted_at_ms}", opening.target.key());
    if let Some(seq) = opening.latest_seq { url.push_str(&format!("&latestSeq={seq}")); }
    url.push_str(&format!("&loginSessionId={login_session_id}"));
    url
}

#[cfg(any(target_os = "windows", test))]
fn posted_at_ms(launch: &str) -> i64 {
    launch.rsplit_once("&loginSessionId=")
        .and_then(|(head, _)| head.split_once('?'))
        .and_then(|(_, query)| query.split('&').find_map(|part| part.strip_prefix("postedAt=")))
        .and_then(|value| value.parse().ok())
        .unwrap_or(i64::MIN)
}

#[cfg(any(target_os = "windows", test))]
fn windows_observed_card(launch: &str, tag: String, group: String) -> Result<crate::native_db::notifications::delivery::ObservedCard, String> {
    let (opening, notification_id, login_session_id) = parse_activation(launch).ok_or("invalid Windows notification activation")?;
    if tag != notification_id || group != "soms-messages" {
        return Err("Windows notification handle does not match activation".into());
    }
    Ok(crate::native_db::notifications::delivery::ObservedCard {
        login_session_id,
        target: opening.target, notification_id,
        handle: PlatformHandle::Windows { tag, group },
        posted_at_ms: posted_at_ms(launch),
    })
}

#[cfg(target_os = "windows")]
pub(crate) fn current_windows_cards(app: &tauri::AppHandle)
    -> Result<Vec<crate::native_db::notifications::delivery::ObservedCard>, String> {
    windows_platform::current_cards(app).map(|cards| cards.into_iter().map(|(card, _)| card).collect())
}

#[cfg(target_os = "windows")]
pub(crate) fn initialize_windows_links(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_deep_link::DeepLinkExt;
    fn consume(app: &tauri::AppHandle, url: &str) {
        if let Some((opening, instance, login_session_id)) = parse_activation(url) {
            if let Some(intent) = NotificationClickIntent::new(login_session_id, instance, opening) {
                tapped(app, intent);
            }
        }
    }
    let target = app.clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            consume(&target, url.as_str());
        }
    });
    if let Some(urls) = app
        .deep_link()
        .get_current()
        .map_err(|error| error.to_string())?
    {
        for url in urls {
            consume(app, url.as_str());
        }
    }
    Ok(())
}

fn tapped(_app: &tauri::AppHandle, intent: NotificationClickIntent) {
    crate::notification_click::offer(intent);
}

#[cfg(test)]
mod execution_tests {
    use super::*;

    #[test]
    fn failure_classification_does_not_depend_on_diagnostic_text() {
        assert!(matches!(
            ExecutionFailure::NotExecuted("uncertain notification: allocation failed".into())
                .into_result(),
            DeliveryResult::NotExecuted,
        ));
        assert!(matches!(
            ExecutionFailure::Rejected("join desktop notification: denied".into()).into_result(),
            DeliveryResult::Rejected,
        ));
        assert!(matches!(
            ExecutionFailure::Uncertain("connection lost".into()).into_result(),
            DeliveryResult::Uncertain,
        ));
    }

    #[test]
    fn preparation_errors_are_not_platform_rejections() {
        assert!(matches!(
            ExecutionFailure::from("owner ended").into_result(),
            DeliveryResult::NotExecuted
        ));
        assert!(matches!(
            ExecutionFailure::from(String::from("invalid coordinates")).into_result(),
            DeliveryResult::NotExecuted
        ));
    }
}

#[cfg(test)]
mod navigation_tests {
    use super::*;

    #[test]
    fn history_observation_requires_the_exact_activation_handle() {
        let instance = uuid::Uuid::new_v4().to_string();
        let launch = activation_url(NotificationOpening::new(7.into(), Some(42)).unwrap(), &instance);
        let card = windows_observed_card(&launch, instance.clone(), "soms-messages".into()).unwrap();
        assert_eq!(card.target, 7.into());
        assert_eq!(card.notification_id, instance);
        assert_eq!(card.handle, PlatformHandle::Windows { tag: instance.clone(), group: "soms-messages".into() });
        assert!(windows_observed_card(&launch, uuid::Uuid::new_v4().to_string(), "soms-messages".into()).is_err());
        assert!(windows_observed_card(&launch, instance.clone(), "other".into()).is_err());
        assert!(windows_observed_card("soms-notification://thread/7", instance, "soms-messages".into()).is_err());
    }

    #[test]
    fn request_activations_roundtrip_without_thread_aliases() {
        let instance = uuid::Uuid::new_v4().to_string();
        for target in [NotificationTarget::FriendRequests {}, NotificationTarget::GroupJoinRequests { thread_id: 7 }] {
            let url = format!("soms-notification://{}/card/{instance}",target.key());
            assert_eq!(parse_activation(&url),Some((NotificationOpening::new(target, None).unwrap(),instance.clone())));
            assert_eq!(windows_observed_card(&url,instance.clone(),"soms-messages".into()).unwrap().target,target);
        }
    }

    #[test]
    fn activation_requires_a_canonical_thread_target() {
        let instance = "550e8400-e29b-41d4-a716-446655440000";
        assert_eq!(
            parse_activation(&format!("soms-notification://thread/7/card/{instance}?latestSeq=42")),
            Some((NotificationOpening::new(7.into(), Some(42)).unwrap(), instance.into()))
        );
        for suffix in ["", "?x=1", "#fragment", "/extra"] {
            let invalid = if suffix.is_empty() {
                "bad".to_owned()
            } else {
                format!("{instance}{suffix}")
            };
            assert_eq!(
                parse_activation(&format!("soms-notification://thread/7/card/{invalid}")),
                None
            );
        }
        for thread in ["0", "07", "-1", "2147483648"] {
            assert_eq!(
                parse_activation(&format!(
                    "soms-notification://thread/{thread}/card/{instance}"
                )),
                None
            );
        }
        for url in [
            "soms-notification://thread/0",
            "soms-notification://thread/07",
            "soms-notification://thread/7?x=1",
            "soms-notification://thread/7#fragment",
            "soms-notification://account/11/thread/7?origin=https%3A%2F%2Fprimary",
            "soms-notification://session/11/thread/7",
            "soms-notification://session/0/thread/7?origin=https%3A%2F%2Fprimary",
            "soms-notification://session/11/thread/07?origin=https%3A%2F%2Fprimary",
            "soms-notification://session/11/thread/7?x=1",
            "soms-notification://session/11/thread/7?origin=",
            "soms-notification://session/11/thread/7?origin=https%3A%2F%2Fprimary&origin=other",
            "soms-notification://session/11/thread/7?origin=https%3A%2F%2Fprimary#fragment",
        ] {
            assert_eq!(parse_activation(url), None);
        }
    }

    #[test]
    fn activation_ceiling_is_explicit_bounded_and_not_part_of_card_identity() {
        let instance = uuid::Uuid::new_v4().to_string();
        for seq in [0, 42, i32::MAX] {
            let opening = NotificationOpening::new(7.into(), Some(seq)).unwrap();
            let url = activation_url(opening, &instance);
            assert_eq!(parse_activation(&url), Some((opening, instance.clone())));
            let card = windows_observed_card(&url, instance.clone(), "soms-messages".into()).unwrap();
            assert_eq!(card.target.key(), "thread/7");
            assert_eq!(card.notification_id, instance);
        }
        for suffix in ["", "?latestSeq=-1", "?latestSeq=2147483648", "?latestSeq=01", "?latestSeq=1.5", "?latestSeq=1&latestSeq=2"] {
            assert_eq!(parse_activation(&format!("soms-notification://thread/7/card/{instance}{suffix}")), None);
        }
        assert_eq!(parse_activation(&format!("soms-notification://friend-requests/card/{instance}?latestSeq=42")), None);
    }

}

#[cfg(target_os = "windows")]
struct WindowsDelivery {
    operation_id: String,
    previous_handle: Option<crate::native_db::notifications::delivery::PlatformHandle>,
}

pub(crate) struct DesktopNotification {
    #[cfg(target_os = "windows")]
    windows: WindowsDelivery,
    notification_id: Option<String>,
    target: NotificationTarget,
    latest_seq: Option<i32>,
    title: String,
    body: String,
    count: i64,
    silent: bool,
}

#[cfg(target_os = "linux")]
mod platform {
    use super::DesktopNotification;

    pub(super) fn update(
        app: tauri::AppHandle,
        input: DesktopNotification,
        owner: std::sync::Arc<crate::login_connection::LoginConnection>,
    ) -> Result<
        Option<crate::native_db::notifications::delivery::PlatformHandle>,
        super::ExecutionFailure,
    > {
        // This platform cannot enumerate notifications. Never reconstruct IDs
        // from local state: shows are new deliveries and removals are no-ops.
        if input.count == 0 {
            return Ok(None);
        }
        let session = super::linux_registry::Session::connect()?;
        let instance = input.notification_id.ok_or("missing notification instance")?;
        let opening = super::NotificationOpening::new(input.target, input.latest_seq)
            .ok_or("invalid notification opening")?;
        let signals = session.signals()?;
        let handle = session.notify(0, &input.title, &input.body, input.silent)?;
        let published_handle = crate::native_db::notifications::delivery::PlatformHandle::Linux {
            daemon: session.identity(),
            id: handle,
        };
        let cancellation = owner.cancellation();
        let listener = session.listen(signals, handle, move |clicked| {
            if clicked && owner.capture_database_work().is_ok() {
                if let Some(intent) = super::NotificationClickIntent::new(
                    String::from(owner.id().clone()), instance.clone(), opening,
                ) {
                    super::tapped(&app, intent);
                }
            }
        });
        // The only retained resource is this invocation's signal task. No
        // target-to-card table is maintained, and later shows cannot replace it.
        tauri::async_runtime::spawn(async move {
            let mut listener = listener;
            tokio::select! {
                _ = cancellation.cancelled() => { listener.abort(); }
                _ = &mut listener => {}
            }
        });
        Ok(Some(published_handle))
    }

    pub(super) fn clear() -> Result<(), String> {
        // Without enumeration there are no known OS cards to close. Login
        // cancellation releases listeners independently of presentation.
        Ok(())
    }
}

#[cfg(target_os = "windows")]
mod windows_platform {
    use super::{DesktopNotification, NotificationTarget};
    use windows::{
        core::HSTRING,
        Data::Xml::Dom::XmlDocument,
        Foundation::TypedEventHandler,
        UI::Notifications::{
            ToastDismissalReason, ToastDismissedEventArgs, ToastNotification,
            ToastNotificationManager,
        },
    };

    const GROUP: &str = "soms-messages";

    pub(super) fn close_tag(tag: &str) -> Result<(), String> {
        let Some(app) = crate::notification_platform::APP.get() else {
            return Err("Windows notification close requires an app handle".into());
        };
        let app_id = HSTRING::from(app.config().identifier.as_str());
        ToastNotificationManager::History()
            .map_err(|error| error.to_string())?
            .RemoveGroupedTagWithId(&HSTRING::from(tag), &HSTRING::from(GROUP), &app_id)
            .map_err(|error| error.to_string())
    }

    /// Read the current OS set without deleting cards or registering callbacks.
    pub(super) fn current_cards(
        app: &tauri::AppHandle,
    ) -> Result<Vec<(crate::native_db::notifications::delivery::ObservedCard, ToastNotification)>, String> {
        let app_id = HSTRING::from(app.config().identifier.as_str());
        let history = ToastNotificationManager::History().map_err(|e| e.to_string())?;
        let items = history.GetHistoryWithId(&app_id).map_err(|e| e.to_string())?;
        let mut cards = Vec::new();
        for index in 0..items.Size().map_err(|e| e.to_string())? {
            let toast = items.GetAt(index).map_err(|e| e.to_string())?;
            let group = toast.Group().map_err(|e| e.to_string())?.to_string();
            if group != GROUP { continue; }
            let tag = toast.Tag().map_err(|e| e.to_string())?.to_string();
            let launch = toast.Content().and_then(|xml| xml.DocumentElement())
                .and_then(|root| root.GetAttribute(&HSTRING::from("launch")))
                .map_err(|e| e.to_string())?.to_string();
            let card = super::windows_observed_card(&launch, tag, group)?;
            cards.push((card, toast));
        }
        Ok(cards)
    }

    // Retain WinRT event subscriptions only; all card and alert policy stays in Rust's owner.
    struct Subscription {
        toast: ToastNotification,
        dismissed: i64,
        operation_id: Option<String>,
    }
    impl Drop for Subscription {
        fn drop(&mut self) {
            let _ = self.toast.RemoveDismissed(self.dismissed);
        }
    }
    fn subscriptions() -> &'static std::sync::Mutex<std::collections::HashMap<String, Subscription>>
    {
        static SUBSCRIPTIONS: std::sync::OnceLock<
            std::sync::Mutex<std::collections::HashMap<String, Subscription>>,
        > = std::sync::OnceLock::new();
        SUBSCRIPTIONS.get_or_init(Default::default)
    }

    pub(super) fn retire_subscription(instance: &str) {
        let retired = subscriptions()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(instance);
        drop(retired);
    }

    fn xml_text(value: &str) -> String {
        value
            .chars()
            .filter(|c| {
                matches!(*c, '\t' | '\n' | '\r')
                    || ('\u{20}'..='\u{d7ff}').contains(c)
                    || ('\u{e000}'..='\u{fffd}').contains(c)
                    || *c >= '\u{10000}'
            })
            .collect::<String>()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    }

    pub(super) fn update(
        app: tauri::AppHandle,
        input: DesktopNotification,
        owner: std::sync::Arc<crate::login_connection::LoginConnection>,
    ) -> Result<
        Option<crate::native_db::notifications::delivery::PlatformHandle>,
        super::ExecutionFailure,
    > {
        let handle = if input.count > 0 {
            Some(
                crate::native_db::notifications::delivery::PlatformHandle::Windows {
                    tag: input
                        .notification_id
                        .clone()
                        .ok_or("missing notification instance")?,
                    group: GROUP.into(),
                },
            )
        } else {
            None
        };
        if input.notification_id.is_none() {
            return Ok(None);
        }
        let mut submitted = false;
        update_inner(app, input, owner, &mut submitted).map_err(|error| {
            if submitted {
                super::ExecutionFailure::Uncertain(error.to_string())
            } else {
                super::ExecutionFailure::NotExecuted(error.to_string())
            }
        })?;
        Ok(handle)
    }

    fn update_inner(
        app: tauri::AppHandle,
        input: DesktopNotification,
        owner: std::sync::Arc<crate::login_connection::LoginConnection>,
        submitted: &mut bool,
    ) -> windows::core::Result<()> {
        let app_id = HSTRING::from(app.config().identifier.as_str());
        let (tag, group) = match &input.windows.previous_handle {
            Some(crate::native_db::notifications::delivery::PlatformHandle::Windows { tag, group }) => {
                (HSTRING::from(tag.as_str()), HSTRING::from(group.as_str()))
            }
            _ => (
                HSTRING::from(input.notification_id.as_deref().unwrap_or_default()),
                HSTRING::from(GROUP),
            ),
        };
        if input.count == 0 {
            let history = ToastNotificationManager::History()?;
            *submitted = true;
            history.RemoveGroupedTagWithId(&tag, &group, &app_id)?;
            let retired = subscriptions()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(input.notification_id.as_deref().unwrap_or_default());
            drop(retired);
            return Ok(());
        }
        let opening = super::NotificationOpening::new(input.target, input.latest_seq)
            .ok_or_else(|| windows::core::Error::from(windows::core::HRESULT(0x80070057_u32 as i32)))?;
        let posted_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|time| time.as_millis() as i64).unwrap_or(0);
        let activation = super::activation_url(
            opening, input.notification_id.as_deref().unwrap_or_default(),
            &String::from(owner.id().clone()), posted_at,
        );
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(format!(
            "<toast activationType=\"protocol\" launch=\"{}\"><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual>{}</toast>",
            xml_text(activation.as_str()), xml_text(&input.title), xml_text(&input.body),
            if input.silent { "<audio silent=\"true\"/>" } else { "" },
        )))?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        toast.SetTag(&tag)?;
        toast.SetGroup(&group)?;
        let instance = input.notification_id.clone().unwrap_or_default();
        let callback_instance = instance.clone();
        let target = input.target;
        let operation_id = input.windows.operation_id;
        let resource_operation = operation_id.clone();
        let retired = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let callback_retired = retired.clone();
        let dismissed = toast.Dismissed(&TypedEventHandler::<
            ToastNotification,
            ToastDismissedEventArgs,
        >::new(move |_, args| {
            // A timed-out banner can remain in Action Center. Only an explicit user
            // dismissal establishes that this card has been removed.
            if let Some(args) = args.as_ref() {
                if args.Reason()? == ToastDismissalReason::UserCanceled {
                    callback_retired.store(true, std::sync::atomic::Ordering::Release);
                    let instance = callback_instance.clone();
                    let operation = operation_id.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let retired = {
                            let mut resources =
                                subscriptions().lock().unwrap_or_else(|e| e.into_inner());
                            if resources
                                .get(&instance)
                                .is_some_and(|r| r.operation_id.as_deref() == Some(operation.as_str()))
                            {
                                resources.remove(&instance)
                            } else {
                                None
                            }
                        };
                        drop(retired);
                    });
                }
            }
            Ok(())
        }))?;
        let subscription = Subscription {
            toast,
            dismissed,
            operation_id: Some(resource_operation),
        };
        let notifier = ToastNotificationManager::CreateToastNotifierWithId(&app_id)?;
        *submitted = true;
        notifier.Show(&subscription.toast)?;
        let previous = {
            let mut resources = subscriptions().lock().unwrap_or_else(|e| e.into_inner());
            if retired.load(std::sync::atomic::Ordering::Acquire) {
                // A callback may run inside Show, before resource registration.
                drop(resources);
                drop(subscription);
                return Ok(());
            }
            resources.insert(instance, subscription)
        };
        drop(previous);
        Ok(())
    }

    pub(super) fn clear(app: &tauri::AppHandle) -> Result<(), String> {
        (|| -> windows::core::Result<()> {
            ToastNotificationManager::History()?.RemoveGroupWithId(
                &HSTRING::from(GROUP),
                &HSTRING::from(app.config().identifier.as_str()),
            )?;
            let retired =
                std::mem::take(&mut *subscriptions().lock().unwrap_or_else(|e| e.into_inner()));
            drop(retired);
            Ok(())
        })()
        .map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub(crate) async fn desktop_badge_refresh(
    app: tauri::AppHandle,
    session_uuid: String,
    user_id: i64,
) -> Result<(), String> {
    crate::notification_platform::badge_refresh(app, session_uuid, user_id).await
}

// Shared permission states stay identical across platforms. Each OS adapter
// constructs only the states supported by its permission API.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DesktopNotificationPermission {
    Unsupported,
    NotDetermined,
    Denied,
    Authorized,
    Provisional,
    Unknown,
}

#[cfg(any(target_os = "macos", test))]
impl DesktopNotificationPermission {
    fn should_request_initial_authorization(self) -> bool {
        matches!(self, Self::NotDetermined)
    }
}

#[cfg(any(target_os = "macos", test))]
fn permission_from_macos_status(status: i32) -> DesktopNotificationPermission {
    match status {
        0 => DesktopNotificationPermission::NotDetermined,
        1 => DesktopNotificationPermission::Denied,
        2 => DesktopNotificationPermission::Authorized,
        3 => DesktopNotificationPermission::Provisional,
        _ => DesktopNotificationPermission::Unknown,
    }
}

#[tauri::command]
pub(crate) async fn desktop_notification_permission(
) -> Result<DesktopNotificationPermission, String> {
    crate::notification_platform::permission().await
}

#[tauri::command]
pub(crate) async fn desktop_notification_request_permission(
) -> Result<DesktopNotificationPermission, String> {
    crate::notification_platform::request_permission().await
}

#[tauri::command]
pub(crate) async fn desktop_notification_open_settings(
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::notification_platform::open_settings(app)
}

#[cfg(test)]
mod permission_tests {
    use super::*;

    #[test]
    fn initial_authorization_only_requests_an_undetermined_permission() {
        use DesktopNotificationPermission::*;

        assert!(NotDetermined.should_request_initial_authorization());
        for permission in [Unsupported, Denied, Authorized, Provisional, Unknown] {
            assert!(
                !permission.should_request_initial_authorization(),
                "must not request initial authorization for {permission:?}"
            );
        }
    }

    #[test]
    fn macos_permission_states_are_explicit_and_unknown_is_not_authorized() {
        assert_eq!(
            permission_from_macos_status(0),
            DesktopNotificationPermission::NotDetermined
        );
        assert_eq!(
            permission_from_macos_status(1),
            DesktopNotificationPermission::Denied
        );
        assert_eq!(
            permission_from_macos_status(2),
            DesktopNotificationPermission::Authorized
        );
        assert_eq!(
            permission_from_macos_status(3),
            DesktopNotificationPermission::Provisional
        );
        assert_eq!(
            permission_from_macos_status(99),
            DesktopNotificationPermission::Unknown
        );
        assert_eq!(
            serde_json::to_string(&permission_from_macos_status(0)).unwrap(),
            "\"notDetermined\""
        );
    }
}

#[tauri::command]
pub(crate) async fn desktop_notification_presentation_changed(
    app: tauri::AppHandle,
) -> Result<(), String> {
    let facts = presentation_facts(&app);
    let Some(target) = crate::native_db::notifications::content::visible_thread(facts) else {
        return Ok(());
    };
    let work = crate::native_db::capture_database_work()?;
    let observed_app = app.clone();
    crate::native_db::notifications::runtime::deliver_batch(
        crate::native_db::notifications::runtime::BatchInput::Commands {
            work: work.clone(),
            commands: vec![crate::native_db::notifications::content::NotificationCommand::Remove { target: target.into() }],
            avatars: Vec::new(),
        },
        false,
        crate::native_db::notifications::runtime::Platform {
            facts: move || Ok(presentation_facts(&observed_app)),
            execute: move |prepared, _avatars| {
                Ok(match tauri::async_runtime::block_on(execute_command(app.clone(), work.clone(), prepared)) {
                    Ok(handle) => crate::native_db::notifications::delivery::DeliveryResult::Accepted { handle },
                    Err(error) => error.into_result(),
                })
            },
        },
    ).await
}

pub(crate) async fn deliver_commands(
    app: tauri::AppHandle,
    work: crate::login_connection::DatabaseWork,
    commands: Vec<crate::native_db::notifications::content::NotificationCommand>,
    allow_alert: bool,
) -> Result<(), String> {
    let observed_app = app.clone();
    crate::native_db::notifications::runtime::deliver_batch(
        crate::native_db::notifications::runtime::BatchInput::Commands { work: work.clone(), commands, avatars: Vec::new() },
        allow_alert,
        crate::native_db::notifications::runtime::Platform {
            facts: move || Ok(presentation_facts(&observed_app)),
            execute: move |prepared, _avatars| {
                Ok(match tauri::async_runtime::block_on(execute_command(app.clone(), work.clone(), prepared)) {
                    Ok(handle) => crate::native_db::notifications::delivery::DeliveryResult::Accepted { handle },
                    Err(error) => error.into_result(),
                })
            },
        },
    ).await
}

/// Native synchronization supplies the captured work and its assembled thread projections.
pub(crate) async fn deliver_batch(
    app: tauri::AppHandle,
    batch: crate::native_db::notifications::NotificationBatch,
) -> Result<(), String> {
    let work = batch.work.clone();
    let observed_app = app.clone();
    crate::native_db::notifications::runtime::deliver_batch(
        crate::native_db::notifications::runtime::BatchInput::Projection(batch),
        true,
        crate::native_db::notifications::runtime::Platform {
            facts: move || Ok(presentation_facts(&observed_app)),
            execute: move |prepared, _avatars| {
                // Shared orchestration calls adapters on its blocking execution thread.
                Ok(match tauri::async_runtime::block_on(execute_command(
                    app.clone(), work.clone(), prepared,
                )) {
                    Ok(handle) => crate::native_db::notifications::delivery::DeliveryResult::Accepted { handle },
                    Err(error) => error.into_result(),
                })
            },
        },
    ).await
}

/// Observe OS window state and reuse the existing native active-thread fact. This
/// adapter reports facts only; shared Rust policy decides notification suppression.
pub(crate) fn presentation_facts(
    app: &tauri::AppHandle,
) -> crate::native_db::notifications::content::PresentationFacts {
    use tauri::Manager;
    let window = app.get_webview_window("main");
    crate::native_db::notifications::content::PresentationFacts {
        visible: window.as_ref().is_some_and(|window| {
            window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true)
        }),
        focused: window
            .as_ref()
            .is_some_and(|window| window.is_focused().unwrap_or(false)),
        // TODO: Consume the session/revision-validated focusedThread published by
        // Web after combining Rust app-focus facts with active Chatbox identity.
        // Until that bridge is wired, do not suppress using unvalidated selection.
        active_thread: None,
    }
}

async fn execute_command(
    app: tauri::AppHandle,
    work: crate::login_connection::DatabaseWork,
    prepared: crate::native_db::notifications::delivery::PreparedDelivery,
) -> Result<Option<PlatformHandle>, ExecutionFailure> {
    use crate::native_db::notifications::content::NotificationCommand;
    let notification_id = prepared.notification_id;
    #[cfg(target_os = "macos")]
    let notification_id = match &prepared.previous_handle {
        Some(crate::native_db::notifications::delivery::PlatformHandle::Macos { identifier }) => {
            Some(identifier.clone())
        }
        Some(_) => return Err("unexpected macOS notification handle".into()),
        None => notification_id.as_deref().map(macos_platform::identifier),
    };
    let (target, latest_seq, title, body, count, silent) = match prepared.command {
        NotificationCommand::Remove { target } => (
            target, None, String::new(), String::new(), 0, true,
        ),
        NotificationCommand::Show(content) => (
            content.target, content.latest_seq, content.title, content.body,
            content.count, content.silent,
        ),
    };
    let request = DesktopNotification {
        #[cfg(target_os = "windows")]
        windows: WindowsDelivery {
            operation_id: prepared.operation_id,
            previous_handle: prepared.previous_handle,
        },
        notification_id,
        target,
        latest_seq,
        title,
        body,
        count,
        silent,
    };
    deliver_notification(app, work, request).await
}

/// Host-owned delivery uses the original database work captured by synchronization.
/// It never reconstructs ownership from mutable renderer or global session state.
async fn deliver_notification(
    app: tauri::AppHandle,
    work: crate::login_connection::DatabaseWork,
    notification: DesktopNotification,
) -> Result<Option<PlatformHandle>, ExecutionFailure> {
    if !notification.target.valid() || notification.count < 0 {
        return Err("invalid desktop notification coordinates".into());
    }
    work.assert_current().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    if notification.count > 0 {
        macos_platform::authorize().await?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        work.assert_current().map_err(|e| e.to_string())?;
        #[cfg(target_os = "linux")]
        {
            platform::update(app, notification, work.owner().clone())
        }
        #[cfg(target_os = "windows")]
        {
            windows_platform::update(app, notification, work.owner().clone())
        }
        #[cfg(target_os = "macos")]
        {
            let _ = app;
            let handle = if notification.count > 0 {
                Some(crate::native_db::notifications::delivery::PlatformHandle::Macos {
                    identifier: notification
                        .notification_id
                        .clone()
                        .ok_or("missing notification instance")?,
                })
            } else {
                None
            };
            macos_platform::update(notification, &String::from(work.owner().id().clone()))?;
            Ok(handle)
        }
    })
    .await
    .map_err(|error| ExecutionFailure::Uncertain(format!("join desktop notification: {error}")))?
}

#[tauri::command]
pub(crate) async fn desktop_notifications_clear(
    app: tauri::AppHandle,
    reset_navigation: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || clear_notifications(&app, reset_navigation))
        .await
        .map_err(|error| format!("join desktop notification clear: {error}"))?
}

/// Close the clicked card from the current OS list. Linux cannot locate one.
pub(crate) fn close_clicked_card(
    intent: &crate::native_db::notifications::opening::NotificationClickIntent,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    { let _ = intent; return Ok(()); }
    #[cfg(target_os = "macos")]
    {
        let id = std::ffi::CString::new(macos_platform::identifier(&intent.notification_id))
            .map_err(|error| error.to_string())?;
        unsafe { macos_platform::close_identifier(id.as_ptr()) };
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    { return windows_platform::close_tag(&intent.notification_id); }
}

/// Called by the logout cleanup task before releasing authentication admission.
pub(crate) fn clear_notifications(
    app: &tauri::AppHandle,
    reset_navigation: bool,
) -> Result<(), String> {
    if reset_navigation {
        crate::notification_click::clear();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        platform::clear()
    }
    #[cfg(target_os = "windows")]
    {
        windows_platform::clear(app)
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        macos_platform::clear()
    }
}
