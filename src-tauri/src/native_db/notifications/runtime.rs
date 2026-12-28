//! Native batch orchestration. OS adapters supply facts and execute commands only.
use crate::native_db::notifications::NotificationTarget;
use super::{
    alert::AlertPolicy,
    content::{NotificationCommand, PresentationFacts},
    delivery::{DeliveryResult, PreparedDelivery},
    presentation, NotificationBatch,
};
use crate::login_connection::DatabaseWork;

#[derive(Clone, Copy)]
pub(crate) struct Platform<
    F = fn() -> Result<PresentationFacts, String>,
    E = fn(PreparedDelivery, Vec<Vec<u8>>) -> Result<DeliveryResult, String>,
> {
    pub(crate) facts: F,
    pub(crate) execute: E,
}

fn policy() -> Result<AlertPolicy, String> {
    let preference =
        super::super::preferences::read_notification_preference("notificationAlertPolicy")?;
    AlertPolicy::from_preference(preference.as_deref())
}

async fn execute<F, E>(
    work: DatabaseWork,
    prepared: PreparedDelivery,
    avatars: Vec<Vec<u8>>,
    platform: Platform<F, E>,
) -> Result<DeliveryResult, String>
where
    F: Fn() -> Result<PresentationFacts, String> + Clone + Send + 'static,
    E: Fn(PreparedDelivery, Vec<Vec<u8>>) -> Result<DeliveryResult, String>
        + Clone
        + Send
        + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        work.assert_current().map_err(|error| error.to_string())?;
        let mut prepared = prepared;
        if let NotificationCommand::Show(content) = &mut prepared.command {
            match policy()? {
                AlertPolicy::Cooldown(interval) => {
                    let last = *work.owner().notification_last_alert.lock()
                        .map_err(|_| "notification alert timing poisoned")?;
                    content.silent |= last.is_some_and(|last|
                        std::time::Instant::now().saturating_duration_since(last) < interval);
                }
                AlertPolicy::OncePerThread => {
                    // The handle comes only from this batch's OS query.
                    content.silent |= prepared.previous_handle.is_some();
                }
            }
        }
        let showing = matches!(&prepared.command, NotificationCommand::Show(_));
        let alerting = matches!(&prepared.command, NotificationCommand::Show(content) if !content.silent);
        let operation_id = prepared.operation_id.clone();
        let result = (platform.execute)(prepared, avatars)
            .map_err(|error| format!("notification operation {operation_id}: {error}"))?;
        if showing && matches!(&result, DeliveryResult::Accepted { handle: None }) {
            return Err("accepted notification show must return a platform handle".into());
        }
        if alerting && matches!(&result, DeliveryResult::Accepted { .. }) {
            *work.owner().notification_last_alert.lock()
                .map_err(|_| "notification alert timing poisoned")? = Some(std::time::Instant::now());
        }
        Ok(result)
    })
    .await
    .map_err(|e| format!("notification execution interrupted: {e}"))?
}

/// Execute a prepared batch while the caller retains both notification lanes.
/// Snapshot lifetime, suppression, receipts and partial failures are identical
/// for database projections and explicit commands.
async fn execute_commands<F, E>(
    work: DatabaseWork,
    snapshot: crate::notification_platform::DeliverySnapshot,
    commands: Vec<NotificationCommand>,
    avatars: Vec<Vec<u8>>,
    allow_alert: bool,
    platform: Platform<F, E>,
) -> Result<(), String>
where
    F: Fn() -> Result<PresentationFacts, String> + Clone + Send + 'static,
    E: Fn(PreparedDelivery, Vec<Vec<u8>>) -> Result<DeliveryResult, String>
        + Clone + Send + 'static,
{
    let mut failures = Vec::new();
    // One fresh observation per delivery batch, before computing OS eviction victims.
    let commands = if commands.iter().any(NotificationCommand::is_message_show) {
        let focus = crate::notification_platform::focus::observe(&work, platform.facts.clone()).await?;
        commands.into_iter().filter_map(|command| command.with_focus(focus)).collect()
    } else {
        commands
    };
    for mut command in snapshot.limit(commands) {
        work.assert_current().map_err(|error| error.to_string())?;
        if let NotificationCommand::Show(content) = &mut command {
            content.silent |= !allow_alert;
        }
        for prepared in snapshot.prepare(command) {
            work.assert_current().map_err(|error| error.to_string())?;
            let showing = matches!(&prepared.command, NotificationCommand::Show(_));
            let result = execute(work.clone(), prepared, avatars.clone(), platform.clone()).await
                .and_then(|receipt| receipt.validate(showing));
            if let Err(error) = result {
                failures.push(error);
            }
        }
    }
    if failures.is_empty() { Ok(()) } else { Err(failures.join("; ")) }
}

pub(crate) enum BatchInput {
    FocusChanged(DatabaseWork),
    Commands {
        work: DatabaseWork,
        commands: Vec<NotificationCommand>,
        avatars: Vec<Vec<u8>>,
    },
    Projection(NotificationBatch),
}

/// One batch entry point owns admission, OS observation and all platform receipts.
pub(crate) async fn deliver_batch<F, E>(
    input: BatchInput,
    allow_alert: bool,
    platform: Platform<F, E>,
) -> Result<(), String>
where
    F: Fn() -> Result<PresentationFacts, String> + Clone + Send + 'static,
    E: Fn(PreparedDelivery, Vec<Vec<u8>>) -> Result<DeliveryResult, String>
        + Clone + Send + 'static,
{
    // This task retains admission through the final receipt even if its caller exits.
    tauri::async_runtime::spawn(deliver_batch_owned(input, allow_alert, platform))
        .await.map_err(|error| format!("join native notification batch: {error}"))?
}

async fn deliver_batch_owned<F, E>(
    input: BatchInput,
    allow_alert: bool,
    platform: Platform<F, E>,
) -> Result<(), String>
where
    F: Fn() -> Result<PresentationFacts, String> + Clone + Send + 'static,
    E: Fn(PreparedDelivery, Vec<Vec<u8>>) -> Result<DeliveryResult, String>
        + Clone + Send + 'static,
{
    let work = match &input {
        BatchInput::FocusChanged(work) | BatchInput::Commands { work, .. } => work.clone(),
        BatchInput::Projection(batch) => batch.work.clone(),
    };
    let owner = work.owner().clone();
    let _batch = owner.notification_batch_lane.lock().await;
    let _delivery = owner.notification_delivery_lane.lock().await;
    work.assert_current().map_err(|e| e.to_string())?;
    let snapshot = crate::notification_platform::delivery_snapshot(String::from(owner.id().clone())).await?;
    let mut batch = match input {
        BatchInput::FocusChanged(_) => {
            if !snapshot.cards().iter().any(|card| matches!(card.target, NotificationTarget::Thread { .. })) {
                return Ok(());
            }
            let super::content::Focus::Thread(thread_id) =
                crate::notification_platform::focus::observe(&work, platform.facts.clone()).await?
            else {
                return Ok(());
            };
            let clear = NotificationCommand::Remove { target: thread_id.into() };
            return execute_commands(work, snapshot, vec![clear], vec![], false, platform).await;
        }
        BatchInput::Commands { commands, avatars, .. } => {
            return execute_commands(work, snapshot, commands, avatars, allow_alert, platform).await;
        }
        BatchInput::Projection(batch) => batch,
    };
    // Re-read under the serial presentation lane: later local reads or feed commits
    // must not be undone by an older queued batch.
    batch.requests = super::super::spawn_owned_database(Ok(work.clone()), move |conn| super::requests::read(conn))
        .await.map_err(|e| e.to_string())??;
    let live = snapshot.cards().iter().map(|card| card.target)
        .collect::<std::collections::BTreeSet<_>>().into_iter().collect::<Vec<_>>();
    let projected = if batch.requests_only {
        let (preferences, language) = super::super::spawn_owned_work(work.clone(), || {
            Ok((super::super::preferences::notification_preferences()?,
                super::super::preferences::notification_language()?))
        }).await.map_err(|error| format!("join notification preferences: {error}"))??;
        let mut commands = batch.requests.iter()
            .map(|value| super::requests::command(value, &preferences, &language, false))
            .collect::<Vec<_>>();
        for target in &live {
            if !matches!(target, NotificationTarget::Thread { .. })
                && !batch.requests.iter().any(|value| value.target == *target)
            {
                commands.push(NotificationCommand::Remove { target: *target });
            }
        }
        presentation::package(commands, batch.unread_total, &[])?
    } else {
        presentation::prepare_batch(work.clone(), &batch, allow_alert, &live).await?
    };
    let delivery_result = execute_commands(
        work, snapshot, projected.commands, projected.avatars, allow_alert, platform,
    ).await;
    if !batch.requests_only {
        *owner.notification_requests.lock().map_err(|_| "request notification state poisoned")? = Some(batch.requests.into_iter().map(|value| (value.target, value)).collect());
    }
    delivery_result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_db::notifications::delivery::{ObservedCard, PlatformHandle};

    fn platform(reject: bool) -> Platform {
        Platform {
            facts: || Ok(Default::default()),
            execute: if reject {
                |_, _| Ok(DeliveryResult::Rejected)
            } else {
                |prepared, _| {
                    // The full merged database has no surviving thread. The same-round
                    // delta below must never resurrect this candidate after removal.
                    assert!(matches!(
                        prepared.command,
                        NotificationCommand::Remove { target: NotificationTarget::Thread { thread_id: 7 } }
                    ));
                    Ok(DeliveryResult::Accepted { handle: None })
                }
            },
        }
    }

    #[tokio::test]
    async fn local_refresh_only_updates_live_request_instances_and_preserves_arrival_baseline() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        crate::native_db::shared_test_location();
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::native_db::create_cache_schema(&conn).unwrap();
        conn.execute("INSERT INTO account_state(singleton,intent_request_end_id,intent_request_read_id) VALUES(1,200,0)",[]).unwrap();
        let owner = crate::login_connection::LoginConnection::preparing(crate::login_session_store::LoginSessionId::try_from(uuid::Uuid::new_v4().to_string()).unwrap(),conn);
        owner.begin_activation().unwrap().commit("token".into()).unwrap();
        let work = owner.capture_database_work().unwrap();
        super::super::requests::capture_baseline(work.clone()).await.unwrap();
        let original = owner.notification_requests.lock().unwrap().clone();
        let mut batch = super::super::from_result(work.clone(),&crate::native_db::attention::ThreadFeedSyncResult { states:vec![],cursor:0,error:None }).await.unwrap();
        batch.requests_existing_only = true;
        deliver_batch(batch,false,Platform { facts: || Ok(Default::default()), execute: |_,_| panic!("local refresh must not recreate dismissed requests") }).await.unwrap();
        assert_eq!(*owner.notification_requests.lock().unwrap(),original);
        let id = uuid::Uuid::new_v4().to_string();
        owner.notification_delivery.lock().unwrap().import_cards(vec![ObservedCard { target:NotificationTarget::FriendRequests {}, notification_id:id.clone(),handle:PlatformHandle::Android { tag:id,id:65536 } }]).unwrap();
        let mut batch = super::super::from_result(work,&crate::native_db::attention::ThreadFeedSyncResult { states:vec![],cursor:0,error:None }).await.unwrap();
        batch.requests_existing_only = true;
        deliver_batch(batch,true,Platform { facts: || Ok(Default::default()), execute: |prepared: PreparedDelivery,_| {
            assert!(matches!(prepared.command,NotificationCommand::Show(value) if value.silent));
            Ok(DeliveryResult::Accepted { handle:prepared.previous_handle })
        } }).await.unwrap();
        assert_eq!(*owner.notification_requests.lock().unwrap(),original);
    }

    #[tokio::test]
    async fn single_command_cannot_operate_cards_while_reconstruction_is_pending() {
        let owner = crate::login_connection::LoginConnection::preparing(
            crate::login_session_store::LoginSessionId::try_from(uuid::Uuid::new_v4().to_string())
                .unwrap(),
            rusqlite::Connection::open_in_memory().unwrap(),
        );
        owner
            .begin_activation()
            .unwrap()
            .commit("test-token".into())
            .unwrap();
        let instance = uuid::Uuid::new_v4().to_string();
        owner
            .notification_delivery
            .lock()
            .unwrap()
            .import_cards(vec![ObservedCard {
                target: NotificationTarget::Thread { thread_id: 7 },
                notification_id: instance.clone(),
                handle: PlatformHandle::Android {
                    tag: instance.clone(),
                    id: 65536,
                },
            }])
            .unwrap();
        *owner.notification_reconstruction.lock().await = Some(vec![(7.into(), instance.clone())]);
        let never = Platform {
            facts: || panic!("paused command must not prepare presentation"),
            execute: |_, _| panic!("paused command must not execute"),
        };
        assert_eq!(
            deliver_command(
                owner.capture_database_work().unwrap(),
                NotificationCommand::Remove { target: NotificationTarget::Thread { thread_id: 7 } },
                vec![],
                false,
                never
            )
            .await
            .unwrap_err(),
            "notification delivery paused for reconstruction"
        );
        assert_eq!(
            owner
                .notification_delivery
                .lock()
                .unwrap()
                .reconstruction_candidates(),
            vec![(7.into(), instance.clone())]
        );
        // OS observations remain independent of admission and do not wait for the lane.
        let _restoring = owner.notification_reconstruction.lock().await;
        owner
            .notification_delivery
            .lock()
            .unwrap()
            .dismissed(7.into(), &instance);
        assert!(owner
            .notification_delivery
            .lock()
            .unwrap()
            .reconstruction_candidates()
            .is_empty());
    }

    #[tokio::test]
    async fn desktop_restoration_imports_before_activation_and_empty_sync_removes_exact_handles() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        crate::native_db::shared_test_location();
        let database = rusqlite::Connection::open_in_memory().unwrap();
        crate::native_db::create_cache_schema(&database).unwrap();
        let owner = crate::login_connection::LoginConnection::preparing(
            crate::login_session_store::LoginSessionId::try_from(uuid::Uuid::new_v4().to_string())
                .unwrap(),
            database,
        );
        let instance = uuid::Uuid::new_v4().to_string();
        let handle = PlatformHandle::Macos {
            identifier: format!("soms-thread-{instance}"),
        };
        owner
            .notification_delivery
            .lock()
            .unwrap()
            .import_cards(vec![ObservedCard {
                target: NotificationTarget::Thread { thread_id: 7 },
                notification_id: instance.clone(),
                handle: handle.clone(),
            }])
            .unwrap();
        *owner.notification_reconstruction.lock().await = Some(vec![(7.into(), instance)]);
        assert!(owner.capture_database_work().is_err());
        owner
            .begin_activation()
            .unwrap()
            .commit("test-token".into())
            .unwrap();
        let batch = super::super::from_result(
            owner.capture_database_work().unwrap(),
            &crate::native_db::attention::ThreadFeedSyncResult {
                states: vec![],
                cursor: 0,
                error: None,
            },
        )
        .await
        .unwrap();
        let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let observed = calls.clone();
        deliver_batch(
            batch,
            true,
            Platform {
                facts: || Ok(Default::default()),
                execute: move |prepared: PreparedDelivery, _| {
                    assert!(matches!(
                        prepared.command,
                        NotificationCommand::Remove { target: NotificationTarget::Thread { thread_id: 7 } }
                    ));
                    assert_eq!(prepared.previous_handle, Some(handle.clone()));
                    observed.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    Ok(DeliveryResult::Accepted { handle: None })
                },
            },
        )
        .await
        .unwrap();
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(owner.notification_reconstruction.lock().await.is_none());
        assert!(owner
            .notification_delivery
            .lock()
            .unwrap()
            .reconstruction_candidates()
            .is_empty());
    }

    #[tokio::test]
    async fn batch_reconstruction_retains_candidates_until_success_and_excludes_same_round_delta() {
        let _filesystem = crate::native_db::FILESYSTEM_TEST_LOCK.lock().unwrap();
        crate::native_db::shared_test_location();
        let database = rusqlite::Connection::open_in_memory().unwrap();
        crate::native_db::create_cache_schema(&database).unwrap();
        let owner = crate::login_connection::LoginConnection::preparing(
            crate::login_session_store::LoginSessionId::try_from(uuid::Uuid::new_v4().to_string())
                .unwrap(),
            database,
        );
        owner
            .begin_activation()
            .unwrap()
            .commit("test-token".into())
            .unwrap();
        let instance = uuid::Uuid::new_v4().to_string();
        owner
            .notification_delivery
            .lock()
            .unwrap()
            .import_cards(vec![ObservedCard {
                target: NotificationTarget::Thread { thread_id: 7 },
                notification_id: instance.clone(),
                handle: PlatformHandle::Android {
                    tag: instance.clone(),
                    id: 65536,
                },
            }])
            .unwrap();
        let candidates = vec![(7.into(), instance)];
        *owner.notification_reconstruction.lock().await = Some(candidates.clone());
        let work = owner.capture_database_work().unwrap();

        let mut partial = super::super::from_result(
            work.clone(),
            &crate::native_db::attention::ThreadFeedSyncResult {
                states: vec![],
                cursor: 0,
                error: Some("offline".into()),
            },
        )
        .await
        .unwrap();
        let never = Platform {
            facts: || panic!("partial sync cannot project"),
            execute: |_, _| panic!("partial sync cannot submit"),
        };
        // Presentation metadata is not an authority for native recovery admission.
        partial.metadata = r#"{"error":null}"#.into();
        assert!(deliver_batch(partial, true, never).await.is_err());
        assert_eq!(
            *owner.notification_reconstruction.lock().await,
            Some(candidates.clone())
        );

        let complete = crate::native_db::attention::ThreadFeedSyncResult {
            states: vec![],
            cursor: 0,
            error: None,
        };
        let batch = super::super::from_result(work.clone(), &complete)
            .await
            .unwrap();
        assert!(deliver_batch(batch, true, platform(true)).await.is_err());
        assert_eq!(
            *owner.notification_reconstruction.lock().await,
            Some(candidates.clone())
        );
        assert_eq!(
            owner
                .notification_delivery
                .lock()
                .unwrap()
                .reconstruction_candidates(),
            candidates
        );

        let mut batch = super::super::from_result(work.clone(), &complete)
            .await
            .unwrap();
        batch.metadata = "not a JNI envelope".into();
        batch.threads.push(super::super::NotificationThread {
            thread_id: 7,
            thread_feed_id: 1,
            message_end_seq: 42,
            unread_count: 1,
            last_read_seq: 0,

            muted: false,
            title: "Peer".into(),
            is_group: false,
            previews: vec![],
        });
        deliver_batch(batch, true, platform(false)).await.unwrap();
        assert!(owner.notification_reconstruction.lock().await.is_none());
        assert!(owner
            .notification_delivery
            .lock()
            .unwrap()
            .reconstruction_candidates()
            .is_empty());

        // Subsequent empty ordinary batches do not enumerate or execute a reconstruction.
        let batch = super::super::from_result(work, &complete).await.unwrap();
        let ordinary = Platform {
            facts: || Ok(Default::default()),
            execute: |_, _| panic!("empty ordinary batch"),
        };
        deliver_batch(batch, true, ordinary).await.unwrap();
    }
}
