use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClientStateFeedItem {
    pub(super) feed_id: Option<i64>,
    #[serde(rename = "type")]
    pub(super) kind: String,
    pub(super) body: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IncomingRequestHead {
    request_end_id: String,
    request_read_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ThreadTombHead {
    thread_id: i64,
    tombstone_end_seq: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ThreadMetaHead {
    thread_id: i64,
    group_meta_feed_end_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClientGroupMetaApply {
    pub(super) thread_id: i64,
    pub(super) namespace_id: i64,
    pub(super) page: ClientGroupMetaPage,
}

/// Group Meta facts one committed page materialized into the thread row, carried on the
/// LOCAL_GROUP_META_COMMITTED event so the renderer patches its in-memory conversation
/// without re-reading the database. `group_meta_recovery_through` is the recovery window
/// boundary: present while a full recovery is open, cleared when it completes.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GroupMetaCommitPatch {
    pub(super) thread_id: i64,
    pub(super) group_meta_feed_id: String,
    pub(super) member_count: i64,
    pub(super) announcement_feed_id: Option<String>,
    pub(super) announcement_text: Option<String>,
    pub(super) announcement_created_at: Option<i64>,
    pub(super) announcement_origin_created_at: Option<i64>,
    pub(super) group_meta_recovery_through: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClientGroupMetaPage {
    #[serde(default)]
    pub(super) account: String,
    pub(super) items: Vec<ClientGroupMetaItem>,
    pub(super) scanned_through: String,
    #[serde(default)]
    pub(super) group_meta_feed_end_id: String,
    #[serde(default)]
    pub(super) has_more: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClientGroupMetaItem {
    pub(super) feed_id: String,
    /// Server copy creation time in epoch milliseconds.
    pub(super) created_at: i64,
    /// Origin publication time; null when the serving server authored the fact.
    pub(super) origin_created_at: Option<i64>,
    pub(super) operation: String,
    #[serde(default)]
    pub(super) body: Value,
}

pub(crate) fn chrono_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}

pub(super) fn read_threads(conn: &Connection) -> Result<Vec<Value>, String> {
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS threads_by_display_order ON threads(
           pinned DESC,
           CASE WHEN pinned != 0 THEN COALESCE(pinned_at, 0) ELSE thread_order_id END DESC,
           thread_id DESC
         );",
    )
    .map_err(|e| format!("ensure thread display order index: {e}"))?;
    let mut stmt = conn
        .prepare(
            "SELECT thread_id FROM threads
             ORDER BY
               pinned DESC,
               CASE WHEN pinned != 0 THEN COALESCE(pinned_at, 0) ELSE thread_order_id END DESC,
               thread_id DESC",
        )
        .map_err(|e| format!("prepare thread read: {e}"))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, i64>(0))
        .map_err(|e| format!("query threads: {e}"))?;
    rows.map(|row| {
        let id = row.map_err(|e| format!("read thread: {e}"))?;
        let mut item = super::thread_store::read(conn, id)?
            .ok_or("thread structure missing while reading list")?;
        super::thread_store::apply_selected_profile(conn, id, &mut item)?;
        Ok(item)
    })
    .collect()
}

#[tauri::command]
pub(crate) async fn native_db_threads() -> Result<Vec<Value>, String> {
    super::spawn_login_database(move |conn| read_threads(conn))
        .await
        .map_err(|e| format!("join thread read: {e}"))?
}

pub(super) fn begin_group_meta_recovery(
    conn: &mut Connection,
    thread_id: i64,
    through: &str,
) -> Result<(), String> {
    through
        .parse::<u64>()
        .map_err(|_| "invalid group-meta recovery boundary".to_string())?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let changed = tx
        .execute(
            "UPDATE group_meta SET member_count=0, feed_id='0',
      recovery_through=?1
      WHERE thread_id=?2",
            params![through, thread_id],
        )
        .map_err(|e| e.to_string())?;
    if changed != 1 {
        return Err("stored group thread is missing its meta row".into());
    }
    tx.commit().map_err(|e| e.to_string())
}

pub(super) fn apply_state_feed_page(
    conn: &mut Connection,
    items: Vec<ClientStateFeedItem>,
    feed_id: i64,
    group_meta: Vec<ClientGroupMetaApply>,
) -> Result<Vec<GroupMetaCommitPatch>, String> {
    apply_state_feed_page_with_resume(conn, items, feed_id, group_meta, None, None)
}

/// Persist the full-snapshot boundary with the page and cursor. None leaves the
/// boundary unchanged. Completed boundaries remain stored; cursor comparison
/// determines whether full recovery is still required.
pub(super) fn apply_state_feed_page_with_resume(
    conn: &mut Connection,
    items: Vec<ClientStateFeedItem>,
    feed_id: i64,
    group_meta: Vec<ClientGroupMetaApply>,
    full_through: Option<i64>,
    target: Option<i64>,
) -> Result<Vec<GroupMetaCommitPatch>, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin state-feed page: {e}"))?;
    let mut patches: Vec<GroupMetaCommitPatch> = Vec::new();
    for update in group_meta {
        if update.namespace_id < 0 {
            return Err("group-meta publisher namespace must be non-negative".into());
        }
        let mut meta = super::group_meta_store::read(&tx, update.thread_id)?;
        for item in update.page.items {
            if item.created_at < 0 {
                return Err("group-meta item createdAt must be non-negative".into());
            }
            if let Some(origin) = item.origin_created_at {
                if origin < 0 {
                    return Err("group-meta item originCreatedAt must be non-negative".into());
                }
            }
            if item.operation == "GROUP_ANNOUNCEMENT" {
                let text = item
                    .body
                    .get("text")
                    .ok_or("GROUP_ANNOUNCEMENT has no text")?;
                if !text.is_null()
                    && !text.as_str().is_some_and(|value| {
                        let count = value.chars().count();
                        (1..=4096).contains(&count)
                    })
                {
                    return Err("invalid GROUP_ANNOUNCEMENT text".into());
                }
                meta.announcement_feed_id = Some(item.feed_id);
                meta.announcement_text = text.as_str().map(str::to_owned);
                meta.announcement_created_at = Some(item.created_at);
                meta.announcement_origin_created_at = item.origin_created_at;
                continue;
            }
            if item.operation != "GROUP_MEMBER_COUNT" {
                return Err("unsupported group-meta operation".into());
            }
            let member_count = item
                .body
                .get("memberCount")
                .and_then(Value::as_i64)
                .filter(|count| *count >= 0)
                .ok_or("GROUP_MEMBER_COUNT has no valid memberCount")?;
            meta.member_count = member_count;
        }
        if !update.page.has_more {
            meta.recovery_through = None;
        }
        meta.feed_id = update.page.scanned_through;
        super::group_meta_store::commit(&tx, update.thread_id, &meta)?;
        patches.push(GroupMetaCommitPatch {
            thread_id: update.thread_id,
            group_meta_feed_id: meta.feed_id,
            member_count: meta.member_count,
            announcement_feed_id: meta.announcement_feed_id,
            announcement_text: meta.announcement_text,
            announcement_created_at: meta.announcement_created_at,
            announcement_origin_created_at: meta.announcement_origin_created_at,
            group_meta_recovery_through: meta.recovery_through,
        });
    }
    for op in &items {
        match op.kind.as_str() {
            "REQUEST_HEAD" => {
                let head: IncomingRequestHead = serde_json::from_value(op.body.clone())
                    .map_err(|e| format!("invalid incoming request head: {e}"))?;
                let end = super::account_state::request_id_to_sqlite(&head.request_end_id)?;
                let read = super::account_state::request_id_to_sqlite(&head.request_read_id)?;
                if read > end {
                    return Err("request read ID exceeds end ID".into());
                }
                tx.execute(
                    "INSERT INTO account_state(singleton,intent_request_end_id,intent_request_read_id)
                     VALUES(1,?1,?2) ON CONFLICT(singleton) DO UPDATE SET
                     intent_request_end_id=excluded.intent_request_end_id,
                     intent_request_read_id=excluded.intent_request_read_id,
                     intent_request_optimistic_read_id=CASE
                       WHEN account_state.intent_request_optimistic_read_id <= excluded.intent_request_read_id
                       THEN NULL ELSE account_state.intent_request_optimistic_read_id END",
                    params![end, read],
                )
                .map_err(|e| format!("save incoming request head: {e}"))?;
            }
            "THREAD_TOMB_HEAD" => {
                let head: ThreadTombHead = serde_json::from_value(op.body.clone())
                    .map_err(|e| format!("invalid thread tomb head: {e}"))?;
                if head.thread_id <= 0 || head.tombstone_end_seq < 0 {
                    return Err("invalid thread tomb head coordinates".into());
                }
                super::thread_resource_sync::advance(
                    &tx, head.thread_id, 0, head.tombstone_end_seq, "0",
                )?;
            }
            "THREAD_META_HEAD" => {
                let head: ThreadMetaHead = serde_json::from_value(op.body.clone())
                    .map_err(|e| format!("invalid thread meta head: {e}"))?;
                if head.thread_id <= 0 {
                    return Err("invalid thread meta head threadId".into());
                }
                let next_end = head
                    .group_meta_feed_end_id
                    .parse::<u64>()
                    .map_err(|_| "invalid groupMetaFeedEndId".to_string())?;
                if head.group_meta_feed_end_id != next_end.to_string() {
                    return Err("invalid groupMetaFeedEndId".into());
                }
                super::thread_resource_sync::advance(
                    &tx, head.thread_id, 0, 0, &head.group_meta_feed_end_id,
                )?;
            }
            _ => return Err("unsupported client state feed item type".into()),
        }
    }
    if let Some(target) = target {
        if target < 0 { return Err("invalid state-feed target".into()); }
        tx.execute(
            "INSERT INTO account_state(singleton,state_feed_target) VALUES(1,?1)
             ON CONFLICT(singleton) DO UPDATE SET state_feed_target=MAX(state_feed_target,excluded.state_feed_target)",
            params![target],
        ).map_err(|e| format!("save state-feed target: {e}"))?;
    }
    match full_through {
        Some(boundary) if boundary >= 0 => {
            tx.execute(
                "INSERT INTO account_state(singleton,state_feed_full_through) VALUES(1,?1)
                 ON CONFLICT(singleton) DO UPDATE SET state_feed_full_through=MAX(COALESCE(account_state.state_feed_full_through,0),excluded.state_feed_full_through)",
                params![boundary],
            ).map_err(|e| format!("save state-feed full boundary: {e}"))?;
        }
        Some(_) => return Err("invalid state-feed full boundary".into()),
        None => {}
    }
    tx.execute(
        "INSERT INTO account_state(singleton,state_feed_id) VALUES(1,?1)
             ON CONFLICT(singleton) DO UPDATE SET state_feed_id=excluded.state_feed_id",
        params![feed_id],
    )
    .map_err(|e| format!("save thread revision: {e}"))?;
    tx.commit()
        .map_err(|e| format!("commit state-feed page: {e}"))?;
    Ok(patches)
}

pub(super) fn apply_group_meta_page(
    conn: &mut Connection,
    update: ClientGroupMetaApply,
) -> Result<Option<GroupMetaCommitPatch>, String> {
    let feed_id = conn
        .query_row(
            "SELECT COALESCE(state_feed_id,0) FROM account_state",
            [],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|e| format!("read state-feed cursor for group meta: {e}"))?
        .unwrap_or(0);
    let patches = apply_state_feed_page(conn, Vec::new(), feed_id, vec![update])?;
    Ok(patches.into_iter().next())
}

/// The current account's server snapshot is the sole authority for conversation visibility.
/// Validate established identity or initialize a new thread. Existing rows are
/// updated only by the field-scoped attention/feed commit in the same transaction.
/// Initialize a thread's identity row once from its validated feed snapshot,
/// or verify that a newer feed page kept the conversation identity stable.
/// Older or equal feed positions are no-ops; all other mutations of existing
/// threads go through operation-scoped commits.
pub(super) fn ensure_thread_identity(
    tx: &rusqlite::Transaction<'_>,
    snapshot: &super::attention::ThreadFeedSnapshot,
) -> Result<(), String> {
    let previous: Option<(i64, String, String, i64)> = tx
        .query_row(
            "SELECT thread_feed_id,kind,subject_account,authority_namespace_id
         FROM threads WHERE thread_id=?1",
            params![snapshot.thread_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|e| format!("read thread identity: {e}"))?;
    if let Some((old_feed, old_kind, old_account, old_namespace)) = previous {
        if old_feed >= i64::from(snapshot.thread_feed_id) {
            return Ok(());
        }
        if old_kind != snapshot.kind {
            return Err("thread type changed".into());
        }
        if old_account != snapshot.subject_account
            || old_namespace != i64::from(snapshot.authority_namespace_id)
        {
            return Err("thread feed changed a conversation identity".into());
        }
        return Ok(());
    }
    super::thread_store::insert(tx, snapshot, snapshot.last_read_seq)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_threads_orders_by_pinned_timestamp_then_thread_order_id() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys=ON;
            CREATE TABLE profiles(
              publisher_namespace_id INTEGER NOT NULL,
              profile_namespace_id INTEGER NOT NULL,
              account TEXT NOT NULL,
              profile_rev INTEGER NOT NULL,
              name TEXT NOT NULL,
              avatar_digest TEXT,
              bio TEXT NOT NULL,
              PRIMARY KEY(publisher_namespace_id,profile_namespace_id,account,profile_rev)
            );",
        )
        .unwrap();
        conn.execute_batch(super::super::thread_store::SCHEMA).unwrap();
        conn.execute_batch(super::super::thread_resource_sync::SCHEMA)
            .unwrap();
        conn.execute_batch(super::super::thread_store::PREVIEW_SCHEMA)
            .unwrap();
        conn.execute_batch(super::super::group_meta_store::SCHEMA)
            .unwrap();

        let make_row = |id: i32, feed: i32, order: i32, pinned: bool, pinned_at: Option<i64>| {
            serde_json::from_value::<super::super::attention::ThreadFeedSnapshot>(
                serde_json::json!({
                    "type": "P2P",
                    "threadId": id,
                    "publisherNamespaceId": 0,
                    "selfMentionNamespaceId": 0,
                    "conversationState": "ACTIVE",
                    "blocked": false,
                    "role": null,
                    "profileAccount": format!("peer-{id}"),
                    "profileRev": 0,
                    "threadFeedId": feed,
                    "threadOrderId": order,
                    "alias": null,
                    "messageEndSeq": 0,
                    "muted": false,
                    "pinned": pinned,
                    "pinnedAt": pinned_at,
                    "joinRequestEndFeedId": 0,
                    "joinRequestReadFeedId": -1,
                    "groupInviteEndFeedId": 0,
                    "lastReadSeq": 0,
                    "announcementReadFeedId": 0,
                    "unreadCount": 0,
                    "previews": [],
                    "notificationPreviews": [],
                }),
            )
            .unwrap()
        };

        super::super::thread_store::insert(&conn, &make_row(1, 100, 10, false, None), 0).unwrap();
        super::super::thread_store::insert(&conn, &make_row(2, 90, 40, false, None), 0).unwrap();
        super::super::thread_store::insert(&conn, &make_row(3, 80, 5, true, Some(1000)), 0).unwrap();
        super::super::thread_store::insert(&conn, &make_row(4, 70, 99, true, Some(2000)), 0).unwrap();

        let ids: Vec<i64> = read_threads(&conn)
            .unwrap()
            .into_iter()
            .map(|row| row["threadId"].as_i64().unwrap())
            .collect();
        assert_eq!(ids, vec![4, 3, 2, 1]);
    }
}
