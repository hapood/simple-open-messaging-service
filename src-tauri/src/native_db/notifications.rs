pub(crate) mod alert;
pub(crate) mod target;
pub(crate) mod opening;
pub(crate) mod requests;
pub(crate) use target::NotificationTarget;
pub(crate) mod content;
pub(crate) mod delivery;
pub(crate) mod restoration;
pub(crate) mod presentation;
pub(crate) mod runtime;
#[cfg(any(target_os = "macos", test))]
pub(crate) mod macos_observation;

/// Deliver the friend-request card for the state page that just changed it.
/// Later thread batches must not rediscover this commit.
pub(crate) async fn deliver_friend_request(
    work: DatabaseWork,
    alert: bool,
) -> Result<(), String> {
    let value = super::spawn_owned_database(Ok(work.clone()), move |conn| {
        requests::read(conn)?
            .into_iter()
            .find(|value| value.target == NotificationTarget::FriendRequests {})
            .ok_or_else(|| "friend request head missing after commit".to_string())
    }).await.map_err(|error| error.to_string())??;
    let (preferences, language) = super::spawn_owned_work(work.clone(), || {
        Ok((super::preferences::notification_preferences()?, super::preferences::notification_language()?))
    }).await.map_err(|error| format!("join friend request notification: {error}"))??;
    let command = requests::command(&value, &preferences, &language, alert);
    #[cfg(target_os = "android")]
    {
        return crate::android_notifications::deliver_commands(work, vec![command], alert).await;
    }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        #[cfg(desktop)]
        if let Some(app) = crate::notification_platform::APP.get() {
            return crate::desktop_notifications::deliver_commands(app.clone(), work, vec![command], alert).await;
        }
        Ok(())
    }
}

/// Local reads update OS cards without waiting for the next server wake.
pub(crate) fn refresh_requests(work: DatabaseWork) {
    tauri::async_runtime::spawn(async move {
        if let Err(error) = refresh_requests_owned(work).await { log::warn!("request notification refresh failed: {error}"); }
    });
}
async fn refresh_requests_owned(work: DatabaseWork) -> Result<(), String> {
    let mut batch = from_result_at(work, vec![], None).await?;
    batch.requests_only = true;
    #[cfg(target_os = "android")]
    { crate::android_notifications::deliver_batch(batch, false).await }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        #[cfg(desktop)]
        if let Some(app) = crate::notification_platform::APP.get() {
            return crate::desktop_notifications::deliver_batch(app.clone(), batch).await;
        }
        Ok(())
    }
}

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use super::attention::{read_state, LocalThreadAttention};
use super::messages::MessageCountOwner;
use crate::login_connection::DatabaseWork;

/// Native projection and encoded image bytes share the captured login owner.
/// `work` is that owner, captured when the batch is assembled, never attached later.
pub(crate) struct NotificationBatch {
    /// In-process cancellation context, never serialized into an OS notification.
    pub(crate) work: DatabaseWork,
    pub(crate) avatars: Vec<Vec<u8>>,
    /// Native consumers use the typed projection directly.
    pub(crate) threads: Vec<NotificationThread>,
    /// Complete account total, not the sum of this delta's notification cards.
    pub(crate) unread_total: i64,
    pub(crate) requests: Vec<requests::RequestAttention>,
    pub(crate) requests_only: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotificationThread {
    pub(crate) thread_id: i32,
    pub(crate) thread_feed_id: i32,
    pub(crate) message_end_seq: i32,
    pub(crate) unread_count: i64,
    pub(crate) last_read_seq: i32,
    pub(crate) muted: bool,
    pub(crate) title: String,
    pub(crate) is_group: bool,
    pub(crate) previews: Vec<Value>,
}

fn projected_count(
    _conn: &Connection,
    state: &LocalThreadAttention,
    _owner: Option<&MessageCountOwner>,
) -> Result<i64, String> {
    let server = state
        .server
        .as_ref()
        .ok_or("missing notification snapshot")?;
    Ok(i64::from(server.unread_count))
}

fn sender_profile(
    conn: &Connection,
    publisher_namespace: i64,
    account: &str,
    profile_namespace: i64,
    revision: i64,
) -> Result<Option<Value>, String> {
    super::contacts::read_profile(
        conn,
        publisher_namespace,
        profile_namespace,
        account,
        revision,
    )
}

/// Test convenience for wakes without an explicit personal-state head.
#[cfg(test)]
pub(crate) fn synchronize(
    proxy: &crate::ServerSessionState,
    target: i32,
) -> impl std::future::Future<Output = Result<Option<NotificationBatch>, String>> + Send + 'static {
    synchronize_heads(proxy, target, if target < 0 { -1 } else { 0 })
}

#[cfg(target_os = "android")]
#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum FeedSyncRequest {
    Poll,
    Targets { targets: Vec<FeedSyncTarget> },
}

#[cfg(target_os = "android")]
#[derive(serde::Deserialize)]
#[serde(tag = "stream", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum FeedSyncTarget {
    Thread { #[serde(rename = "feedId")] feed_id: i32 },
    State { #[serde(rename = "feedId")] feed_id: i32 },
}

#[cfg(target_os = "android")]
pub(crate) async fn synchronize_request(
    proxy: &crate::ServerSessionState,
    request: FeedSyncRequest,
) -> Result<Option<NotificationBatch>, String> {
    use super::attention::{FeedBoundary, NativeThreadFeedIntent};
    #[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
    enum Stream { State, Thread }
    let mut targets = std::collections::BTreeMap::<Stream, FeedBoundary<i32>>::new();
    match request {
        FeedSyncRequest::Poll => {
            targets.insert(Stream::State, FeedBoundary::Poll);
            targets.insert(Stream::Thread, FeedBoundary::Poll);
        }
        FeedSyncRequest::Targets { targets: requested } => {
            if requested.is_empty() { return Err("feed targets must not be empty".into()); }
            for target in requested {
                let (stream, feed_id) = match target {
                    FeedSyncTarget::Thread { feed_id } => (Stream::Thread, feed_id),
                    FeedSyncTarget::State { feed_id } => (Stream::State, feed_id),
                };
                if feed_id < 0 { return Err("invalid feed coordinate".into()); }
                targets.entry(stream).and_modify(|boundary| {
                    if let FeedBoundary::Through(previous) = boundary {
                        *previous = (*previous).max(feed_id);
                    }
                }).or_insert(FeedBoundary::Through(feed_id));
            }
        }
    }
    // Capture one owner before executing either stream. An absent stream has no
    // executor call; Through(0) remains a real coordinate, never an absence marker.
    let thread = targets.remove(&Stream::Thread).map(|boundary|
        NativeThreadFeedIntent::capture(None, proxy, boundary)
    ).transpose()?;
    let work = match &thread {
        Some(intent) => intent.database_work(),
        None => super::capture_database_work()?,
    };
    if let Some(boundary) = targets.remove(&Stream::State) {
        let boundary = match boundary {
            FeedBoundary::Poll => FeedBoundary::Poll,
            FeedBoundary::Through(value) => FeedBoundary::Through(i64::from(value)),
        };
        let request = crate::login_request::LoginRequest::capture(proxy, work.owner().clone())?;
        super::state_feed_sync::synchronize_owned(
            work.clone(), request, boundary,
        ).await?;
    }
    if let Some(intent) = thread {
        // Thread page commits publish through NativeEvents inside the executor.
        let result = intent.synchronize().await?;
        return from_result_at(work, result.states, result.error)
            .await.map(Some);
    }
    Ok(None)
}

#[cfg(any(target_os = "android", desktop, test))]
pub(crate) async fn from_result(
    work: DatabaseWork,
    result: &super::attention::ThreadFeedSyncResult,
) -> Result<NotificationBatch, String> {
    from_result_at(
        work,
        result.states.clone(),
        result.error.clone(),
    )
    .await
}

async fn from_result_at(
    work: DatabaseWork,
    states: Vec<LocalThreadAttention>,
    error: Option<String>,
) -> Result<NotificationBatch, String> {
    super::spawn_owned_database(Ok(work.clone()), move |conn| {
        assemble(conn, &work, states, error)
    })
    .await
    .map_err(|e| format!("join notification assembly: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::super::attention::ThreadFeedSnapshot;
    use super::*;
    use base64::Engine;
    use rusqlite::params;

    fn avatar_store() -> std::sync::MutexGuard<'static, ()> {
        let guard = super::super::FILESYSTEM_TEST_LOCK.lock().unwrap();
        super::super::shared_test_location();
        guard
    }

    fn notification_test_work() -> crate::login_connection::DatabaseWork {
        let database = Connection::open_in_memory().unwrap();
        crate::native_db::create_cache_schema(&database).unwrap();
        let id = crate::login_session_store::LoginSessionId::try_from(uuid::Uuid::new_v4().to_string()).unwrap();
        crate::login_connection::LoginConnection::preparing(id, database)
            .capture_database_work()
            .unwrap()
    }

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON; CREATE TABLE settings(key TEXT PRIMARY KEY,value_json TEXT,updated_at INTEGER);").unwrap();
        super::super::create_cache_schema(&conn).unwrap();
        conn.execute(
            "INSERT INTO account_state(singleton,self_profile_json) VALUES(1,?1)",
            [r#"{"account":"me"}"#],
        )
        .unwrap();
        conn
    }

    fn preview(
        seq: i32,
        rev: i32,
        status: &str,
        text: Option<&str>,
    ) -> super::super::attention::ThreadPreview {
        serde_json::from_value(serde_json::json!({
            "seq": seq,
            "createdAt": "2026-01-01T00:00:00Z",
            "sender": {"account":"peer","profileNamespaceId":0,"profileRev":rev},
            "status": status,
            "presentation": {"kind":"text","text":text},
        }))
        .unwrap()
    }

    fn state(local: i32) -> LocalThreadAttention {
        LocalThreadAttention {
            notification_changed: true,
            notification_silent: false,
            thread_id: 7,
            local_read_seq: Some(local),
            server: Some(ThreadFeedSnapshot {
                kind: "P2P".into(),
                authority_namespace_id: 0,
                self_mention_namespace_id: None,
                conversation_state: "ACTIVE".into(),
                blocked: false,
                role: None,
                subject_account: "peer".into(),
                thread_id: 7,
                thread_feed_id: 8,
                thread_order_id: 8,
                muted: false,
                pinned: false,
                pinned_at: None,
                alias: None,
                message_end_seq: 10,
                author: Some(super::super::attention::ThreadAuthor {
                    account: "peer".into(),
                    namespace_id: 0,
                }),
                thread_profile_rev: 0,
                join_request_end_feed_id: 0,
                join_request_read_feed_id: -1,
                group_invite_end_feed_id: 0,
                last_read_seq: 2,
                announcement_read_feed_id: 0,
                unread_count: 8,
                previews: vec![preview(10, 1, "LIVE", Some("self-only list text"))],
                notification_previews: vec![
                    preview(5, 1, "USER_RETRACTION", None),
                    preview(6, 1, "LIVE", Some("hello")),
                ],
            }),
        }
    }

    fn save(conn: &Connection, state: &LocalThreadAttention) {
        if super::super::thread_store::read(conn, state.thread_id as i64)
            .unwrap()
            .is_none()
        {
            let server = state.server.as_ref().unwrap();
            super::super::thread_store::insert(
                conn,
                server,
                state.local_read_seq.unwrap_or(server.last_read_seq),
            )
            .unwrap();
        }
        super::super::attention::write_state(conn, state).unwrap();
    }

    #[test]
    fn notification_count_is_server_owned_regardless_of_local_reads() {
        let conn = db();
        for (seq, account) in [(3, "peer"), (4, "me"), (5, "peer")] {
            let payload = if seq == 5 {
                serde_json::json!({"threadId":7,"seq":seq,"contentType":"TOMB",
                    "isDeleted":true,"deletionType":"USER_RETRACTION"})
            } else {
                serde_json::json!({"threadId":7,"seq":seq,"contentType":"TEXT",
                    "isDeleted":false,"creator":{"account":account,"namespaceId":0}})
            };
            conn.execute("INSERT INTO messages(thread_id,seq,created_at,payload_json) VALUES(1,7,?1,0,?2)",
                params![seq, payload.to_string()]).unwrap();
        }
        let owner = MessageCountOwner {
            account: "me".into(),
            namespace_id: 0,
        };
        assert_eq!(
            projected_count(&conn, &state(5), Some(&owner)).unwrap(),
            8
        );
        assert_eq!(
            projected_count(&conn, &state(20), Some(&owner)).unwrap(),
            8
        );
        let mut rollback = state(2);
        rollback.server.as_mut().unwrap().last_read_seq = 5;
        assert_eq!(
            projected_count(&conn, &rollback, Some(&owner)).unwrap(),
            8
        );
    }

    #[test]
    fn reconstruction_includes_unchanged_state_without_changing_delta_selection() {
        let _filesystem = avatar_store();
        let mut conn = db();
        let mut merged = state(2);
        merged.notification_changed = false;
        save(&conn, &merged);
        assert!(assemble(&mut conn, &notification_test_work(), vec![merged.clone()], None).unwrap().threads.is_empty());
        let rebuilt = assemble_selected(&mut conn, vec![merged.clone()], None).unwrap();
        assert_eq!(rebuilt.threads.len(), 1);
        assert_eq!(rebuilt.threads[0].thread_id, merged.thread_id);
        assert_eq!(rebuilt.threads[0].message_end_seq, merged.server.as_ref().unwrap().message_end_seq);
        assert!(!merged.notification_changed);
        assert!(assemble_selected(&mut conn, vec![], None).unwrap().threads.is_empty());
        merged.notification_changed = true;
        let delta = assemble(&mut conn, &notification_test_work(), vec![merged], None).unwrap();
        assert_eq!(serde_json::to_value(&rebuilt.threads).unwrap(), serde_json::to_value(&delta.threads).unwrap());
    }

    #[test]
    fn assembly_uses_latest_local_read_and_separates_deduplicated_avatar_bytes() {
        let mut conn = db();
        let delivered = state(2);
        save(&conn, &delivered);
        let bytes = vec![0_u8, 128, 255];
        let _filesystem = avatar_store();
        let digest = super::super::profile_avatars::save(
            Some(&base64::engine::general_purpose::STANDARD.encode(&bytes)),
        )
        .unwrap()
        .unwrap();
        conn.execute(
            "INSERT INTO profiles(publisher_namespace_id,profile_namespace_id,account,profile_rev,name,avatar_digest,bio) VALUES(1,0,0,'peer',1,'Peer',?1,'')",
            [digest.clone()],
        )
        .unwrap();
        let batch = assemble(&mut conn, &notification_test_work(), vec![delivered.clone()], None).unwrap();
        let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
        assert_eq!(batch.avatars, vec![bytes]);
        assert_eq!(batch.threads[0].previews[0]["presentation"]["text"], "hello");
        assert_eq!(metadata["threads"][0]["previews"][0]["avatarIndex"], 0);
        assert_eq!(metadata["threads"][0]["previews"].as_array().unwrap().len(), 1);
        assert_eq!(
            metadata["threads"][0]["previews"][0]["status"],
            "LIVE"
        );
        assert!(!batch.metadata.contains(&digest));
        save(&conn, &state(5));
        let batch = assemble(&mut conn, &notification_test_work(), vec![delivered], None).unwrap();
        let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
        assert_eq!(
            metadata["threads"][0]["previews"].as_array().unwrap().len(),
            1
        );
        assert!(metadata["threads"][0].get("hasUnreadMention").is_none());
    }

    #[test]
    fn assembly_projects_rfc3339_timestamps_for_native_consumers() {
        let _filesystem = avatar_store();
        for (timestamp, expected) in [
            ("2026-01-01T00:00:00Z", 1767225600000_i64),
            ("2026-01-01T00:00:00.123Z", 1767225600123_i64),
            ("2026-01-01T08:00:00+08:00", 1767225600000_i64),
        ] {
            let mut conn = db();
            let mut delivered = state(2);
            let mut value = serde_json::to_value(preview(6, 1, "LIVE", Some("hello"))).unwrap();
            value["createdAt"] = serde_json::json!(timestamp);
            delivered.server.as_mut().unwrap().notification_previews =
                vec![serde_json::from_value(value).unwrap()];
            save(&conn, &delivered);
            let batch = assemble(&mut conn, &notification_test_work(), vec![delivered], None).unwrap();
            let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
            let preview = &metadata["threads"][0]["previews"][0];
            assert_eq!(preview["timestamp"].as_i64(), Some(expected));
            assert!(preview.get("createdAt").is_none());
            assert_eq!(batch.threads[0].previews[0]["timestamp"].as_i64(), Some(expected));
        }
    }

    #[test]
    fn preview_sender_revision_wins_over_stale_thread_peer_avatar() {
        let mut conn = db();
        let mut delivered = state(2);
        delivered.server.as_mut().unwrap().notification_previews = vec![preview(6, 2, "LIVE", Some("new"))];
        save(&conn, &delivered);
        let _filesystem = avatar_store();
        let bytes = vec![10_u8, 20, 30];
        let digest = super::super::profile_avatars::save(
            Some(&base64::engine::general_purpose::STANDARD.encode(&bytes)),
        )
        .unwrap()
        .unwrap();
        conn.execute(
            "INSERT INTO profiles(publisher_namespace_id,profile_namespace_id,account,profile_rev,name,avatar_digest,bio) VALUES(1,0,0,'peer',1,'Old peer',NULL,'')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO profiles(publisher_namespace_id,profile_namespace_id,account,profile_rev,name,avatar_digest,bio) VALUES(1,0,0,'peer',2,'New peer',?1,'')",
            [digest.clone()],
        )
        .unwrap();

        let batch = assemble(&mut conn, &notification_test_work(), vec![delivered], None).unwrap();
        let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
        assert_eq!(batch.avatars, vec![bytes]);
        assert_eq!(
            metadata["threads"][0]["previews"][0]["senderName"],
            "New peer"
        );
        assert_eq!(metadata["threads"][0]["previews"][0]["avatarIndex"], 0);
    }

    #[test]
    fn preview_profiles_use_thread_publisher_and_sender_publisher_space_namespace() {
        let conn = db();
        for (publisher, namespace, name) in [
            (7, 0, "Publisher-local member"),
            (7, 2, "Correct member"),
            (2, 2, "Wrong diagonal"),
            (0, 0, "Wrong receiver-local"),
        ] {
            super::super::contacts::write_profile(
                &conn,
                &serde_json::json!({
                    "publisherNamespaceId": publisher, "profileNamespaceId": namespace,
                    "account": "alice", "profileRev": 3, "name": name,
                    "avatarDigest": null, "bio": "",
                }),
            )
            .unwrap();
        }
        assert_eq!(
            sender_profile(&conn, 7, "alice", 2, 3).unwrap().unwrap()["name"],
            "Correct member"
        );
        assert_eq!(
            sender_profile(&conn, 7, "alice", 0, 3).unwrap().unwrap()["name"],
            "Publisher-local member"
        );
        assert!(sender_profile(&conn, 8, "alice", 2, 3)
            .unwrap()
            .is_none());
        assert!(sender_profile(&conn, 7, "alice", 2, 4)
            .unwrap()
            .is_none());
    }

    #[test]
    fn alias_titles_use_the_snapshot_and_clear_to_the_profile() {
        let mut conn = db();
        let mut delivered = state(2);
        let server = delivered.server.as_mut().unwrap();
        server.kind = "GROUP".into();
        server.role = Some("MEMBER".into());
        server.subject_account = "!group".into();
        delivered.server.as_mut().unwrap().alias = Some("Private name".into());
        save(&conn, &delivered);
        let batch = assemble(&mut conn, &notification_test_work(), vec![delivered.clone()], None).unwrap();
        let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
        assert_eq!(metadata["threads"][0]["title"], "Private name");
        assert_eq!(batch.threads[0].title, "Private name");
        assert!(batch.threads[0].is_group);
        assert_eq!(serde_json::to_value(&batch.threads).unwrap(), metadata["threads"]);
        delivered.server.as_mut().unwrap().alias = None;
        save(&conn, &delivered);
        let batch = assemble(&mut conn, &notification_test_work(), vec![delivered.clone()], None).unwrap();
        let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
        assert_eq!(metadata["threads"][0]["title"], "!group");
        delivered.server.as_mut().unwrap().thread_profile_rev = 3;
        save(&conn, &delivered);
        super::super::contacts::write_profile(&conn, &serde_json::json!({
            "account":"!group","domain":"local","publisherNamespaceId":0,"profileNamespaceId":0,"profileRev":3,
            "name":"Resolved group","avatarDigest":null,"bio":"",
        })).unwrap();
        let batch = assemble(&mut conn, &notification_test_work(), vec![delivered.clone()], None).unwrap();
        let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
        assert_eq!(metadata["threads"][0]["title"], "Resolved group");
        assert_eq!(
            super::super::thread_store::read(&conn, 7)
                .unwrap()
                .unwrap()["profile"]["name"],
            "!group"
        );
        delivered.notification_changed = false;
        let batch = assemble(&mut conn, &notification_test_work(), vec![delivered], None).unwrap();
        let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
        assert!(metadata["threads"].as_array().unwrap().is_empty());
    }

    #[test]
    fn blocked_notification_clears_card_without_changing_account_badge_total() {
        let mut conn = db();
        let mut blocked = state(2);
        blocked.server.as_mut().unwrap().blocked = true;
        save(&conn, &blocked);
        conn.execute("UPDATE threads SET server_unread_count=8 WHERE user_id=1", []).unwrap();
        let batch = assemble(&mut conn, &notification_test_work(), vec![blocked], None).unwrap();
        assert_eq!(batch.unread_total, 8);
        assert_eq!(batch.threads.len(), 1);
        assert_eq!(batch.threads[0].unread_count, 0);
        assert!(batch.threads[0].previews.is_empty());
        assert!(batch.avatars.is_empty());
        let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
        assert_eq!(metadata["threads"][0]["unreadCount"], 0);
        assert_eq!(metadata["unreadTotal"], 8);
    }

    #[test]
    fn no_consumed_states_means_no_notification_even_if_database_has_unread() {
        let mut conn = db();
        save(&conn, &state(2));
        conn.execute("UPDATE threads SET server_unread_count=17 WHERE user_id=1", []).unwrap();
        let batch = assemble(&mut conn, &notification_test_work(), vec![], None).unwrap();
        assert_eq!(batch.unread_total, 17);
        assert_eq!(batch.login_session_id, "");
        let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
        assert_eq!(metadata["threads"], serde_json::json!([]));
        assert_eq!(metadata["unreadTotal"], 17);
        assert!(batch.avatars.is_empty());
    }

    #[tokio::test]
    async fn batch_assembly_carries_its_login_and_rejects_ended_work() {
        use crate::login_connection::LoginConnection;
        use crate::login_session_store::LoginSessionId;
        let database = Connection::open_in_memory().unwrap();
        crate::native_db::create_cache_schema(&database).unwrap();
        let id = LoginSessionId::try_from(uuid::Uuid::new_v4().to_string()).unwrap();
        let owner = LoginConnection::preparing(id.clone(), database);
        owner
            .begin_activation()
            .unwrap()
            .commit("notification-token".into())
            .unwrap();
        let work = owner.capture_database_work().unwrap();
        let result = crate::native_db::attention::ThreadFeedSyncResult {
            states: vec![],
            cursor: 0,
            error: None,
        };
        let batch = from_result(work, &result).await.unwrap();
        assert_eq!(batch.login_session_id, String::from(id.clone()));
        let metadata: Value = serde_json::from_str(&batch.metadata).unwrap();
        assert_eq!(
            metadata["commitEvent"]["loginSessionId"],
            batch.login_session_id
        );
        assert_eq!(
            metadata["commitEvent"]["event"],
            "LOCAL_THREAD_FEED_COMMITTED"
        );
        assert_eq!(metadata["commitEvent"]["data"], metadata["commit"]);
        let captured = batch.work.as_ref().expect("runtime batch retains its work");
        assert!(std::sync::Arc::ptr_eq(captured.owner(), &owner));
        captured.assert_current().unwrap();
        let stale = owner.capture_database_work().unwrap();
        owner.end().unwrap();
        assert!(captured.assert_current().is_err());
        match from_result(stale, &result).await {
            Err(error) => assert_eq!(error, "native login superseded"),
            Ok(_) => panic!("an ended login assembled a notification batch"),
        }
    }
}

fn assemble(
    conn: &mut Connection,
    work: &DatabaseWork,
    states: Vec<LocalThreadAttention>,
    error: Option<String>,
) -> Result<NotificationBatch, String> {
    let states = states.into_iter().filter(|state| state.notification_changed);
    // Avatar reads touch last_render, so reserve the writer before taking the read snapshot.
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let profile_json: Option<String> = tx
        .query_row(
            "SELECT self_profile_json FROM account_state",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    let profile: Option<Value> = profile_json
        .map(|json| serde_json::from_str(&json))
        .transpose()
        .map_err(|e| e.to_string())?;
    let owner = profile
        .as_ref()
        .and_then(|value| value["account"].as_str())
        .map(|account| MessageCountOwner {
            account: account.into(),
            namespace_id: 0,
        });
    let mut notifications = Vec::new();
    let mut avatars = super::profile_avatars::AvatarBatch::default();
    for delivered in states {
        // UI reads may have advanced since the page commit. Reconcile against the current local position.
        let current = read_state(&tx, delivered.thread_id)?;
        let Some(server) = current.server.as_ref() else {
            continue;
        };
        if delivered
            .server
            .as_ref()
            .is_none_or(|value| value.thread_feed_id != server.thread_feed_id)
        {
            continue;
        }
        let local = current.local_read_seq.unwrap_or(server.last_read_seq);
        // Blocking suppresses notification presentation, not the shared unread total.
        let count = if server.blocked { 0 } else {
            projected_count(&tx, &current, owner.as_ref())?
        };
        // Resolve the thread title without materializing the conversation list preview.
        let mut thread = serde_json::json!({"account": server.subject_account});
        super::thread_store::apply_selected_profile(
            &tx,
            i64::from(current.thread_id),
            &mut thread,
        )?;
        let mut previews = Vec::new();
        if let Some(preview) = server.latest_notification()
            .filter(|preview| !server.blocked && preview.seq > local)
        {
            let preview = serde_json::to_value(preview)
                .map_err(|e| format!("encode notification preview: {e}"))?;
            let account = preview["sender"]["account"]
                .as_str()
                .ok_or("invalid preview sender")?;
            let publisher_namespace = i64::from(server.authority_namespace_id);
            let profile_namespace = preview["sender"]["profileNamespaceId"]
                .as_i64()
                .ok_or("invalid preview sender namespace")?;
            let revision = preview["sender"]["profileRev"]
                .as_i64()
                .ok_or("invalid preview sender revision")?;
            let profile = sender_profile(
                &tx,
                publisher_namespace,
                account,
                profile_namespace,
                revision,
            )?;
            let domain = super::profile_namespaces::display_domain(
                &tx,
                publisher_namespace,
                profile_namespace,
            )?;
            let name = profile
                .as_ref()
                .and_then(|value| value["name"].as_str())
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| match domain.as_deref() {
                    Some(domain) => format!("{account}@{domain}"),
                    None => account.to_owned(),
                });
            let mut value = preview.clone();
            let timestamp = preview["createdAt"].as_str()
                .ok_or("missing notification timestamp")?
                .parse::<chrono::DateTime<chrono::FixedOffset>>()
                .map_err(|e| format!("invalid notification timestamp: {e}"))?
                .timestamp_millis();
            value.as_object_mut().ok_or("invalid notification preview")?.remove("createdAt");
            value["timestamp"] = serde_json::json!(timestamp);
            value["senderName"] = Value::String(name);
            if let Some(digest) = profile
                .as_ref()
                .and_then(|value| value["avatarDigest"].as_str())
            {
                let index = avatars.index(digest)?;
                if let Some(index) = index {
                    value["avatarIndex"] = serde_json::json!(index);
                }
            }
            previews.push(value);
        }
        let title = server
            .alias
            .as_deref()
            .filter(|alias| !alias.is_empty())
            .or_else(|| thread["profile"]["name"].as_str())
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
            .or_else(|| {
                previews
                    .first()
                    .and_then(|value| value["senderName"].as_str())
                    .map(str::to_owned)
            })
            .unwrap_or_default();
        notifications.push(NotificationThread {
            thread_id: current.thread_id,
            thread_feed_id: server.thread_feed_id,
            message_end_seq: server.message_end_seq,
            unread_count: count,
            last_read_seq: local,
            muted: server.muted || delivered.notification_silent,
            title,
            is_group: server.kind == "GROUP",
            previews,
        });
    }
    let requests = requests::read(&tx)?;
    let unread_total = super::unread::unread_total(&tx)?;
    if let Some(error) = error {
        log::warn!("notification projection follows a partial feed synchronization: {error}");
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(NotificationBatch {
        work: work.clone(),
        unread_total,
        threads: notifications,
        requests,
        requests_only: false,
        avatars: avatars.bytes,
    })
}
