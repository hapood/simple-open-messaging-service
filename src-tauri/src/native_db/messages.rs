use std::collections::BTreeSet;

#[path = "quote.rs"]
mod quote;

#[tauri::command]
pub(crate) async fn native_db_read_quote_target(
    session_id: LoginSessionId,
    user_id: i64,
    thread_id: i64,
    anchor: quote::HistoryAnchor,
) -> Result<Option<Value>, String> {
    super::spawn_owned_database(history_work(&session_id), move |conn| {
        quote::read_quote_target(conn, user_id, thread_id, &anchor)
    })
    .await
    .map_err(|e| format!("join quote target read: {e}"))?
}

#[cfg(test)]
#[path = "../tests/native_deletion_baseline_tests.rs"]
mod deletion_baseline_tests;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;

fn emit_message_commit(events: &crate::realtime::NativeEvents, user_id: i64, thread_id: i64) {
    let _ = events.emit(
        "soms-sse-event",
        serde_json::json!({
            "event": "LOCAL_MESSAGE_DB_COMMITTED", "status": 0,
            "message": "local message cache committed",
            "data": { "userId": user_id, "threadId": thread_id },
        }),
    );
}

use super::{json_text, parse_json};
use crate::login_connection::DatabaseWork;
use crate::login_request::LoginRequest;
use crate::login_session_store::LoginSessionId;
use crate::ServerSessionState;

/// A queued renderer invocation must not resolve a later login, even for the same user.
fn history_work(session_id: &LoginSessionId) -> Result<DatabaseWork, String> {
    let work = super::capture_database_work()?;
    if work.owner().id() != session_id {
        return Err("native login superseded".into());
    }
    Ok(work)
}

#[tauri::command]
pub(crate) async fn native_db_get_message_ranges(
    session_id: LoginSessionId,
    user_id: i64,
    thread_id: i64,
) -> Result<Vec<MessageRange>, String> {
    read_native_message_ranges(&history_work(&session_id)?, user_id, thread_id).await
}

#[tauri::command]
pub(crate) async fn native_db_get_message_head(
    session_id: LoginSessionId,
    user_id: i64,
    thread_id: i64,
) -> Result<Option<i64>, String> {
    read_native_message_head(&history_work(&session_id)?, user_id, thread_id).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CommitMessagePageInput {
    thread_id: i64,
    scan: Option<MessageInterval>,
    messages: Vec<Value>,
    gaps: Vec<ServerMessageRange>,
    known_newest_seq: Option<i64>,
}

#[tauri::command]
pub(crate) async fn native_db_commit_message_page(
    app: tauri::AppHandle,
    proxy: tauri::State<'_, ServerSessionState>,
    session_id: LoginSessionId,
    user_id: i64,
    input: CommitMessagePageInput,
    registered: tauri::ipc::Channel<String>,
) -> Result<CommittedMessagePage, String> {
    let work = history_work(&session_id)?;
    let request = LoginRequest::capture(&proxy, work.owner().clone())?;
    let events = crate::realtime::NativeEvents::for_database_work(Some(&app), work.clone());
    let consumer = work.child();
    let _registration = super::history_ipc::register_commit(consumer.cancellation(), registered)?;
    let thread_id = input.thread_id;
    let page = commit_native_message_page(
        consumer,
        user_id,
        thread_id,
        input.scan,
        input.messages,
        input.gaps,
        input.known_newest_seq,
    )
    .await?;
    work.assert_current().map_err(|e| e.to_string())?;
    emit_message_commit(&events, user_id, thread_id);
    super::resource_scheduler::wake_tomb_cutoff(work, request, user_id, thread_id, events);
    Ok(page)
}

pub(super) struct NativeHistoryIntent {
    work: DatabaseWork,
    request: LoginRequest,
    thread_id: i64,
}

impl NativeHistoryIntent {
    pub(super) fn capture(
        proxy: &ServerSessionState,
        user_id: i64,
        thread_id: i64,
    ) -> Result<Self, String> {
        if user_id <= 0 || thread_id <= 0 {
            return Err("native history demand has an invalid owner or thread".into());
        }
        let work = super::capture_database_work()?;
        let request = LoginRequest::capture(proxy, work.owner().clone())?;
        work.assert_current().map_err(|e| e.to_string())?;
        Ok(Self {
            work,
            request,
            thread_id,
        })
    }
}

pub(super) fn normalize_message_creator(message: &mut Value) {
    if let Some(creator) = message.get_mut("creator").and_then(Value::as_object_mut) {
        // Creator is a coordinate-only address, not a display/routing snapshot.
        creator.remove("domain");
    }
}

fn message_tomb(thread_id: i64, seq: i64, reason: &str) -> Result<Value, String> {
    if thread_id <= 0 || seq <= 0 {
        return Err("message has invalid coordinates".into());
    }
    if !matches!(reason, "USER_RETRACTION" | "MODERATION_REMOVAL") {
        return Err("invalid message deletion type".into());
    }
    Ok(serde_json::json!({
        "threadId": thread_id, "seq": seq,
        "contentType": "TOMB", "isDeleted": true, "deletionType": reason,
    }))
}

fn prepare_message(mut message: Value) -> Result<Value, String> {
    let thread_id = message
        .get("threadId")
        .and_then(Value::as_i64)
        .filter(|id| *id > 0)
        .ok_or("message has invalid threadId")?;
    message_seq(&message, thread_id)?;
    if message.get("contentType").and_then(Value::as_str) == Some("TOMB")
        || message.get("isDeleted").and_then(Value::as_bool) == Some(true)
    {
        return Err("message pages must contain live bodies only".into());
    }
    normalize_message_creator(&mut message);
    Ok(message)
}

fn store_message_deletion(
    tx: &rusqlite::Transaction<'_>,
    user_id: i64,
    thread_id: i64,
    seq: i64,
    reason: &str,
) -> Result<(), String> {
    let tomb = message_tomb(thread_id, seq, reason)?;
    quote::remember_deletion(tx, user_id, thread_id, seq)?;
    tx.execute(
        "INSERT INTO messages(user_id, thread_id, seq, created_at, payload_json)
         VALUES(?1, ?2, ?3, 0, ?4)
         ON CONFLICT(user_id, thread_id, seq) DO UPDATE SET
           created_at=0, payload_json=excluded.payload_json",
        params![user_id, thread_id, seq, json_text(&tomb)?],
    )
    .map_err(|e| format!("store message deletion tomb: {e}"))?;
    Ok(())
}

/// Insert live bodies only. Deletion-feed writes own tomb replacement separately.
fn upsert_message_batch(
    tx: &rusqlite::Transaction<'_>,
    user_id: i64,
    messages: &[&Value],
) -> Result<(), String> {
    if user_id <= 0 {
        return Err("message has invalid owner".into());
    }
    let mut statement = tx
        .prepare(
            "INSERT INTO messages(user_id, thread_id, seq, created_at, payload_json)
         SELECT ?1, json_extract(value, '$.threadId'), json_extract(value, '$.seq'),
                COALESCE(json_extract(value, '$.createdAt'), 0), value
         FROM json_each(?2) WHERE 1
         ON CONFLICT(user_id, thread_id, seq) DO NOTHING",
        )
        .map_err(|e| format!("prepare message batch: {e}"))?;
    // Bound serialized statement size without imposing SQLite's per-variable limit on a page.
    for chunk in messages.chunks(256) {
        statement
            .execute(params![
                user_id,
                serde_json::to_string(chunk).map_err(|e| e.to_string())?
            ])
            .map_err(|e| format!("write message batch: {e}"))?;
    }
    Ok(())
}

/// The login's single SQLite connection mutex encloses this entire read/filter/write transaction,
/// including tomb feeds and body eviction. A second per-thread mutex adds no exclusion. Never move
/// these reads outside the owned database callback or open a parallel physical connection.
fn insert_uncovered_messages(
    tx: &rusqlite::Transaction<'_>,
    user_id: i64,
    thread_id: i64,
    current: &[MessageRange],
    messages: Vec<Value>,
) -> Result<(), String> {
    let candidates: Vec<&Value> = messages
        .iter()
        .filter(|message| {
            let seq = message["seq"]
                .as_i64()
                .expect("validated message coordinate");
            !range_containing(current, seq)
                .is_some_and(|range| range.state == MessageRangeState::LocalCovered)
        })
        .collect();
    upsert_message_batch(tx, user_id, &candidates)?;
    quote::reconcile(tx, user_id, thread_id, &messages)
}

#[cfg(test)]
#[path = "../tests/native_message_write_tests.rs"]
mod tomb_tests;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MessageCountOwner {
    pub(super) account: String,
    pub(super) namespace_id: i32,
}

/// Count non-self message slots, not sequence distance. Deletion markers are not messages and
/// contribute zero, independently of any identity or timestamp in an incoming server tomb.
pub(super) fn count_unread_message_slots(
    conn: &Connection,
    user_id: i64,
    thread_id: i32,
    after_seq: i32,
    through_seq: i32,
    owner: &MessageCountOwner,
) -> Result<i64, String> {
    if user_id <= 0
        || thread_id <= 0
        || after_seq < 0
        || through_seq < after_seq
        || owner.account.is_empty()
        || owner.namespace_id < 0
    {
        return Err("invalid unread message count range or identity".into());
    }
    let namespace = owner.namespace_id;
    conn.query_row(
        "SELECT COUNT(*) FROM messages
         WHERE user_id=?1 AND thread_id=?2 AND seq>?3 AND seq<=?4
           AND COALESCE(json_extract(payload_json, '$.isDeleted'), 0) != 1
           AND json_type(payload_json, '$.creator') IN ('object', 'null')
           AND NOT COALESCE(
             json_extract(payload_json, '$.creator.account')=?5
             AND json_extract(payload_json, '$.creator.namespaceId')=?6, 0)",
        params![
            user_id,
            thread_id,
            after_seq,
            through_seq,
            owner.account,
            namespace
        ],
        |row| row.get(0),
    )
    .map_err(|e| format!("count unread message slots: {e}"))
}

#[tauri::command]
pub(crate) async fn native_db_count_unread_message_slots(
    user_id: i64,
    thread_id: i32,
    after_seq: i32,
    through_seq: i32,
    owner: MessageCountOwner,
) -> Result<i64, String> {
    super::spawn_login_database(move |conn| {
        count_unread_message_slots(conn, user_id, thread_id, after_seq, through_seq, &owner)
    })
    .await
    .map_err(|e| format!("join unread message count: {e}"))?
}

#[tauri::command]
pub(crate) async fn native_db_query_messages(
    session_id: LoginSessionId,
    user_id: i64,
    thread_id: i64,
    anchor: Option<i64>,
    order_by: String,
    take: i64,
) -> Result<Vec<Value>, String> {
    query_cached_messages(
        history_work(&session_id)?,
        user_id,
        thread_id,
        anchor,
        order_by,
        take,
    )
    .await
}

async fn query_cached_messages(
    work: DatabaseWork,
    user_id: i64,
    thread_id: i64,
    anchor: Option<i64>,
    order_by: String,
    take: i64,
) -> Result<Vec<Value>, String> {
    super::spawn_owned_database(Ok(work), move |conn| {
        let (sql, bound) = match (order_by.as_str(), anchor) {
            ("desc", Some(anchor)) => (
                "SELECT payload_json FROM messages
                 WHERE user_id = ?1 AND thread_id = ?2 AND seq < ?3
                   AND json_type(payload_json, '$.createdAt') IS NOT NULL
                    AND COALESCE(json_extract(payload_json, '$.isDeleted'), 0) != 1
                 ORDER BY seq DESC LIMIT ?4",
                anchor,
            ),
            ("asc", Some(anchor)) => (
                "SELECT payload_json FROM messages
                 WHERE user_id = ?1 AND thread_id = ?2 AND seq > ?3
                   AND json_type(payload_json, '$.createdAt') IS NOT NULL
                    AND COALESCE(json_extract(payload_json, '$.isDeleted'), 0) != 1
                 ORDER BY seq ASC LIMIT ?4",
                anchor,
            ),
            ("desc", None) => (
                "SELECT payload_json FROM messages
                 WHERE user_id = ?1 AND thread_id = ?2 AND seq <= ?3
                   AND json_type(payload_json, '$.createdAt') IS NOT NULL
                    AND COALESCE(json_extract(payload_json, '$.isDeleted'), 0) != 1
                 ORDER BY seq DESC LIMIT ?4",
                i64::MAX,
            ),
            ("asc", None) => (
                "SELECT payload_json FROM messages
                 WHERE user_id = ?1 AND thread_id = ?2 AND seq >= ?3
                   AND json_type(payload_json, '$.createdAt') IS NOT NULL
                    AND COALESCE(json_extract(payload_json, '$.isDeleted'), 0) != 1
                 ORDER BY seq ASC LIMIT ?4",
                i64::MIN,
            ),
            (other, _) => return Err(format!("unknown message order: {other}")),
        };
        let mut stmt = conn
            .prepare(sql)
            .map_err(|e| format!("prepare message query: {e}"))?;
        let rows = stmt
            .query_map(params![user_id, thread_id, bound, take.max(0)], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|e| format!("query messages: {e}"))?;
        rows.map(|row| {
            row.map_err(|e| format!("read message: {e}"))
                .and_then(parse_json)
        })
        .collect()
    })
    .await
    .map_err(|e| format!("join message query: {e}"))?
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(crate) enum MessageRangeState {
    LocalCovered,
    ServerPending,
    ServerUnavailable,
}

impl MessageRangeState {
    #[cfg(test)]
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::LocalCovered => "LOCAL_COVERED",
            Self::ServerPending => "SERVER_PENDING",
            Self::ServerUnavailable => "SERVER_UNAVAILABLE",
        }
    }

    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "LOCAL_COVERED" => Ok(Self::LocalCovered),
            "SERVER_PENDING" => Ok(Self::ServerPending),
            "SERVER_UNAVAILABLE" => Ok(Self::ServerUnavailable),
            _ => Err(format!("invalid message range state: {value}")),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessageRange {
    pub(crate) thread_id: i64,
    pub(crate) left: i64,
    pub(crate) right: i64,
    pub(crate) state: MessageRangeState,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessageInterval {
    pub(crate) left: i64,
    pub(crate) right: i64,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServerMessageRange {
    pub(crate) left: i64,
    pub(crate) right: i64,
    pub(crate) state: MessageRangeState,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommittedMessagePage {
    messages: Vec<Value>,
    ranges: Vec<MessageRange>,
}

pub(super) fn load_message_ranges(
    conn: &Connection,
    user_id: i64,
    thread_id: i64,
) -> Result<Vec<MessageRange>, String> {
    let mut statement = conn
        .prepare(
            "SELECT left_exclusive, right_inclusive, state
             FROM message_ranges
             WHERE user_id=?1 AND thread_id=?2
             ORDER BY left_exclusive ASC",
        )
        .map_err(|e| format!("prepare message range query: {e}"))?;
    let rows = statement
        .query_map(params![user_id, thread_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| format!("query message ranges: {e}"))?;
    rows.map(|row| {
        let (left, right, state) = row.map_err(|e| format!("read message range: {e}"))?;
        Ok(MessageRange {
            thread_id,
            left,
            right,
            state: MessageRangeState::parse(&state)?,
        })
    })
    .collect()
}

pub(crate) fn validate_message_ranges(
    thread_id: i64,
    ranges: &[MessageRange],
) -> Result<(), String> {
    let mut previous: Option<MessageRange> = None;
    for range in ranges {
        if range.thread_id != thread_id {
            return Err("invalid canonical message range".to_string());
        }
        validate_interval(
            MessageInterval {
                left: range.left,
                right: range.right,
            },
            "stored message range",
        )?;
        if let Some(previous) = previous {
            if range.left < previous.right
                || (range.left == previous.right && range.state == previous.state)
            {
                return Err("message ranges are not canonical".to_string());
            }
        }
        previous = Some(*range);
    }
    Ok(())
}

fn validate_interval(interval: MessageInterval, label: &str) -> Result<(), String> {
    const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;
    if interval.left < 0 || interval.right <= interval.left || interval.right > MAX_SAFE_INTEGER {
        return Err(format!(
            "invalid {label} interval ({},{}]",
            interval.left, interval.right
        ));
    }
    Ok(())
}

fn interval_contains(interval: MessageInterval, left: i64, right: i64) -> bool {
    interval.left <= left && interval.right >= right
}

fn intervals_overlap(a: MessageInterval, b: MessageInterval) -> bool {
    a.left < b.right && a.right > b.left
}

fn resolve_message_range_state(
    current: Option<MessageRangeState>,
    incoming: Option<MessageRangeState>,
) -> Option<MessageRangeState> {
    match incoming {
        None => current,
        Some(MessageRangeState::LocalCovered) => Some(MessageRangeState::LocalCovered),
        Some(MessageRangeState::ServerPending) => match current {
            Some(MessageRangeState::LocalCovered | MessageRangeState::ServerUnavailable) => current,
            _ => Some(MessageRangeState::ServerPending),
        },
        Some(MessageRangeState::ServerUnavailable) => match current {
            Some(MessageRangeState::LocalCovered) => current,
            _ => Some(MessageRangeState::ServerUnavailable),
        },
    }
}

pub(crate) fn reduce_message_ranges(
    thread_id: i64,
    current: &[MessageRange],
    scan: Option<MessageInterval>,
    gaps: &[ServerMessageRange],
    message_seqs: &[i64],
) -> Result<Vec<MessageRange>, String> {
    validate_message_ranges(thread_id, current)?;
    let Some(scan) = scan else {
        if !gaps.is_empty() || !message_seqs.is_empty() {
            return Err("an empty message scan cannot contain messages or gaps".to_string());
        }
        return Ok(current.to_vec());
    };
    validate_interval(scan, "message scan")?;

    let mut previous_gap: Option<ServerMessageRange> = None;
    for gap in gaps {
        let interval = MessageInterval {
            left: gap.left,
            right: gap.right,
        };
        validate_interval(interval, "server gap")?;
        if gap.state == MessageRangeState::LocalCovered {
            return Err("server gap cannot be local coverage".to_string());
        }
        if !intervals_overlap(interval, scan) {
            return Err("server gap does not intersect the actual scan".to_string());
        }
        if previous_gap.is_some_and(|previous| gap.left < previous.right) {
            return Err("server gaps overlap or are not sorted".to_string());
        }
        previous_gap = Some(*gap);
    }

    let mut unique_message_seqs = BTreeSet::new();
    for seq in message_seqs {
        if *seq <= 0 || *seq <= scan.left || *seq > scan.right {
            return Err(format!("message sequence {seq} is outside the actual scan"));
        }
        if !unique_message_seqs.insert(*seq) {
            return Err(format!("duplicate message sequence: {seq}"));
        }
        if gaps.iter().any(|gap| *seq > gap.left && *seq <= gap.right) {
            return Err(format!("message sequence {seq} overlaps a server gap"));
        }
    }

    let mut boundaries = BTreeSet::from([scan.left, scan.right]);
    for range in current {
        boundaries.insert(range.left);
        boundaries.insert(range.right);
    }
    for gap in gaps {
        boundaries.insert(gap.left);
        boundaries.insert(gap.right);
    }
    let boundaries: Vec<_> = boundaries.into_iter().collect();
    let mut output: Vec<MessageRange> = Vec::new();
    for pair in boundaries.windows(2) {
        let left = pair[0];
        let right = pair[1];
        let current_state = current
            .iter()
            .find(|range| {
                interval_contains(
                    MessageInterval {
                        left: range.left,
                        right: range.right,
                    },
                    left,
                    right,
                )
            })
            .map(|range| range.state);
        let returned_gap = gaps.iter().find(|gap| {
            interval_contains(
                MessageInterval {
                    left: gap.left,
                    right: gap.right,
                },
                left,
                right,
            )
        });
        // Full intersecting response gaps cannot classify unrequested coordinates.
        let incoming = interval_contains(scan, left, right)
            .then(|| returned_gap.map_or(MessageRangeState::LocalCovered, |gap| gap.state));
        let Some(state) = resolve_message_range_state(current_state, incoming) else {
            continue;
        };
        if let Some(previous) = output.last_mut() {
            if previous.right == left && previous.state == state {
                previous.right = right;
                continue;
            }
        }
        output.push(MessageRange {
            thread_id,
            left,
            right,
            state,
        });
    }
    Ok(output)
}

async fn read_native_message_ranges(
    work: &DatabaseWork,
    user_id: i64,
    thread_id: i64,
) -> Result<Vec<MessageRange>, String> {
    super::spawn_owned_database(Ok(work.clone()), move |conn| {
        let ranges = load_message_ranges(conn, user_id, thread_id)?;
        validate_message_ranges(thread_id, &ranges)?;
        Ok(ranges)
    })
    .await
    .map_err(|error| format!("join native message range read: {error}"))?
}

async fn read_native_message_head(
    work: &DatabaseWork,
    user_id: i64,
    thread_id: i64,
) -> Result<Option<i64>, String> {
    super::spawn_owned_database(Ok(work.clone()), move |conn| {
        let head: Option<i64> = conn
            .query_row(
                // Match IndexedDB: only an explicit history head suppresses bootstrap.
                "SELECT message_head FROM threads WHERE user_id=?1 AND thread_id=?2",
                params![user_id, thread_id],
                |row| row.get::<_, Option<i64>>(0),
            )
            .optional()
            .map_err(|error| format!("read native message head: {error}"))?
            .ok_or("thread message progress is not initialized")?;
        Ok(head)
    })
    .await
    .map_err(|error| format!("join native message head read: {error}"))?
}

fn load_live_messages_by_seqs(
    conn: &Connection,
    user_id: i64,
    thread_id: i64,
    seqs: &[i64],
) -> Result<Vec<Value>, String> {
    let mut statement = conn
        .prepare(
            "SELECT payload_json FROM json_each(?3) AS requested
         JOIN messages ON seq=requested.value
         WHERE user_id=?1 AND thread_id=?2
           AND json_type(payload_json, '$.createdAt') IS NOT NULL
           AND COALESCE(json_extract(payload_json, '$.isDeleted'), 0) != 1
         ORDER BY CAST(requested.key AS INTEGER)",
        )
        .map_err(|e| format!("prepare committed message lookup: {e}"))?;
    let rows = statement
        .query_map(
            params![
                user_id,
                thread_id,
                serde_json::to_string(seqs).map_err(|e| e.to_string())?
            ],
            |row| row.get::<_, String>(0),
        )
        .map_err(|e| format!("query committed messages: {e}"))?;
    rows.map(|row| {
        row.map_err(|e| format!("read committed message: {e}"))
            .and_then(parse_json)
    })
    .collect()
}

fn message_seq(message: &Value, thread_id: i64) -> Result<i64, String> {
    if message.get("threadId").and_then(Value::as_i64) != Some(thread_id) {
        return Err("history message belongs to another thread".to_string());
    }
    message
        .get("seq")
        .and_then(Value::as_i64)
        .filter(|seq| *seq > 0)
        .ok_or_else(|| "history message has an invalid sequence".to_string())
}

fn range_containing(ranges: &[MessageRange], coordinate: i64) -> Option<MessageRange> {
    ranges
        .iter()
        .copied()
        .find(|range| coordinate > range.left && coordinate <= range.right)
}

pub(crate) async fn commit_native_message_page(
    work: DatabaseWork,
    user_id: i64,
    thread_id: i64,
    scan: Option<MessageInterval>,
    messages: Vec<Value>,
    gaps: Vec<ServerMessageRange>,
    known_newest_seq: Option<i64>,
) -> Result<CommittedMessagePage, String> {
    let commit_work = work.clone();
    super::spawn_owned_database(Ok(work), move |conn| {
        if known_newest_seq.is_some_and(|seq| !(0..=9_007_199_254_740_991).contains(&seq)) {
            return Err("known newest message sequence is invalid".to_string());
        }
        if user_id <= 0 || thread_id <= 0 {
            return Err("message page has invalid owner or thread".into());
        }
        // Validate the raw response, including rows that coverage or tombs will later exclude.
        let messages = messages
            .into_iter()
            .map(prepare_message)
            .collect::<Result<Vec<_>, _>>()?;
        let message_seqs = messages
            .iter()
            .map(|message| {
                let message_thread_id = message
                    .get("threadId")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| "message has no numeric threadId".to_string())?;
                let seq = message
                    .get("seq")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| "message has no numeric seq".to_string())?;
                if message_thread_id != thread_id {
                    return Err("message page contains a message from another thread".to_string());
                }
                Ok(seq)
            })
            .collect::<Result<Vec<_>, String>>()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("begin message page commit: {e}"))?;
        if read_deleted_hwm(&tx, user_id, thread_id)?.is_none() {
            return Err("thread message progress is not initialized".into());
        }
        let current = load_message_ranges(&tx, user_id, thread_id)?;
        let ranges = reduce_message_ranges(thread_id, &current, scan, &gaps, &message_seqs)?;

        insert_uncovered_messages(&tx, user_id, thread_id, &current, messages)?;
        // Return stored live values for response coordinates only: preserve covered local values
        // without exposing deletion markers or adding other cached messages from the scan.
        let committed_messages =
            load_live_messages_by_seqs(&tx, user_id, thread_id, &message_seqs)?;

        tx.execute(
            "DELETE FROM message_ranges WHERE user_id=?1 AND thread_id=?2",
            params![user_id, thread_id],
        )
        .map_err(|e| format!("replace message ranges: {e}"))?;
        tx.execute(
            "INSERT INTO message_ranges(
               user_id, thread_id, left_exclusive, right_inclusive, state
             ) SELECT ?1, ?2, json_extract(value, '$.left'), json_extract(value, '$.right'),
                      json_extract(value, '$.state') FROM json_each(?3)",
            params![
                user_id,
                thread_id,
                serde_json::to_string(&ranges).map_err(|e| e.to_string())?
            ],
        )
        .map_err(|e| format!("insert canonical message ranges: {e}"))?;

        if let Some(incoming) = known_newest_seq {
            update_message_head(&tx, user_id, thread_id, incoming)?;
        }
        commit_work.assert_current().map_err(|e| e.to_string())?;
        tx.commit()
            .map_err(|e| format!("commit message page: {e}"))?;
        Ok(CommittedMessagePage {
            messages: committed_messages,
            ranges,
        })
    })
    .await
    .map_err(|e| format!("join message page commit: {e}"))?
}

#[path = "history_interval.rs"]
mod history_interval;
pub(crate) use history_interval::HistoryIntervalEvent;

impl NativeHistoryIntent {
    pub(super) fn isolate_consumer(&mut self) -> tokio_util::sync::CancellationToken {
        self.work = self.work.child();
        self.work.cancellation()
    }
}

#[derive(Serialize, Debug)]
pub(crate) struct SparseCommit {
    messages: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<Value>,
}

fn put_cached_messages(
    tx: &rusqlite::Transaction<'_>,
    user_id: i64,
    messages: Vec<Value>,
    evidence: Option<quote::QuoteEvidence>,
) -> Result<SparseCommit, String> {
    if user_id <= 0 {
        return Err("message has invalid owner".into());
    }
    let mut by_thread = std::collections::BTreeMap::<i64, Vec<Value>>::new();
    let mut positions = std::collections::BTreeMap::new();
    for (index, message) in messages.into_iter().enumerate() {
        let message = prepare_message(message)?;
        let thread_id = message["threadId"].as_i64().unwrap();
        let seq = message["seq"].as_i64().unwrap();
        if positions.insert((thread_id, seq), index).is_some() {
            return Err("duplicate cached message coordinate".into());
        }
        by_thread.entry(thread_id).or_default().push(message);
    }
    let mut live = vec![None; positions.len()];
    for (thread_id, messages) in by_thread {
        let current = load_message_ranges(tx, user_id, thread_id)?;
        validate_message_ranges(thread_id, &current)?;
        let seqs = messages
            .iter()
            .map(|row| message_seq(row, thread_id))
            .collect::<Result<Vec<_>, _>>()?;
        insert_uncovered_messages(tx, user_id, thread_id, &current, messages)?;
        for row in load_live_messages_by_seqs(tx, user_id, thread_id, &seqs)? {
            let seq = message_seq(&row, thread_id)?;
            let index = positions
                .get(&(thread_id, seq))
                .ok_or("unexpected cached slot")?;
            live[*index] = Some(row);
        }
    }
    let target = evidence
        .map(|item| quote::store_outcome(tx, user_id, item))
        .transpose()?;
    Ok(SparseCommit {
        messages: live.into_iter().flatten().collect(),
        target,
    })
}

#[tauri::command]
pub(crate) async fn native_db_set_message_media_status(
    user_id: i64,
    thread_id: i64,
    seq: i64,
    status: String,
) -> Result<bool, String> {
    if user_id <= 0
        || thread_id <= 0
        || seq <= 0
        || !matches!(
            status.as_str(),
            "ready" | "pending" | "downloading" | "failed"
        )
    {
        return Err("invalid message media status update".into());
    }
    super::spawn_owned_database(super::capture_database_work(), move |conn| {
        conn.execute(
            "UPDATE messages SET payload_json=json_set(payload_json,'$.mediaStatus',?4)
             WHERE user_id=?1 AND thread_id=?2 AND seq=?3
               AND COALESCE(json_extract(payload_json,'$.isDeleted'),0)=0
               AND json_extract(payload_json,'$.contentType')!='TOMB'
               AND COALESCE(json_extract(payload_json,'$.mediaStatus'),'')!=?4",
            params![user_id, thread_id, seq, status],
        )
        .map(|count| count > 0)
        .map_err(|e| format!("update message media status: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn native_db_put_cached_messages(
    app: tauri::AppHandle,
    proxy: tauri::State<'_, ServerSessionState>,
    session_id: LoginSessionId,
    user_id: i64,
    messages: Vec<Value>,
    evidence: Option<quote::QuoteEvidence>,
) -> Result<SparseCommit, String> {
    let work = history_work(&session_id)?;
    let commit_events = crate::realtime::NativeEvents::for_database_work(Some(&app), work.clone());
    let request = LoginRequest::capture(&proxy, work.owner().clone())?;
    let body_threads: BTreeSet<i64> = messages
        .iter()
        .filter(|message| message.get("contentType").and_then(Value::as_str) != Some("TOMB"))
        .filter_map(|message| message.get("threadId").and_then(Value::as_i64))
        .collect();
    let mut thread_ids = body_threads.clone();
    if let Some(item) = &evidence {
        thread_ids.insert(item.thread_id);
    }
    let commit_work = work.clone();
    let live = super::spawn_owned_database(Ok(work.clone()), move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| format!("begin cached message write: {error}"))?;
        let live = put_cached_messages(&tx, user_id, messages, evidence)?;
        commit_work.assert_current().map_err(|e| e.to_string())?;
        tx.commit()
            .map_err(|error| format!("commit cached message write: {error}"))?;
        Ok::<_, String>(live)
    })
    .await
    .map_err(|error| format!("join cached message write: {error}"))??;
    work.assert_current().map_err(|e| e.to_string())?;
    for thread_id in thread_ids {
        emit_message_commit(&commit_events, user_id, thread_id);
        if body_threads.contains(&thread_id) {
            super::resource_scheduler::wake_tomb_cutoff(
                work.clone(),
                request.clone(),
                user_id,
                thread_id,
                commit_events.clone(),
            );
        }
    }
    Ok(live)
}

#[tauri::command]
pub(crate) async fn native_db_put_message_head(
    session_id: LoginSessionId,
    user_id: i64,
    thread_id: i64,
    known_newest_seq: i64,
) -> Result<(), String> {
    if user_id <= 0 || thread_id <= 0 || known_newest_seq < 0 {
        return Err("invalid native message head".to_string());
    }
    super::spawn_owned_database(history_work(&session_id), move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| format!("begin message head write: {error}"))?;
        update_message_head(&tx, user_id, thread_id, known_newest_seq)?;
        tx.commit()
            .map_err(|error| format!("commit message head write: {error}"))
    })
    .await
    .map_err(|error| format!("join message head write: {error}"))?
}

pub(super) fn read_tombstone_cutoff(
    conn: &Connection,
    user_id: i64,
    thread_id: i64,
) -> Result<i64, String> {
    conn.query_row("SELECT MAX(
        COALESCE((SELECT MAX(seq) FROM messages WHERE user_id=?1 AND thread_id=?2),0),
        COALESCE((SELECT MAX(right_inclusive) FROM message_ranges WHERE user_id=?1 AND thread_id=?2),0))",
        params![user_id,thread_id], |row| row.get(0))
        .map_err(|e| format!("read tombstone cutoff: {e}"))
}

pub(super) fn read_deleted_hwm(
    conn: &Connection,
    user_id: i64,
    thread_id: i64,
) -> Result<Option<i64>, String> {
    conn.query_row(
        "SELECT deleted_hwm FROM threads WHERE user_id=?1 AND thread_id=?2",
        params![user_id, thread_id],
        |row| row.get::<_, i64>(0),
    )
    .optional()
    .map_err(|e| format!("get deleted hwm: {e}"))
}

#[tauri::command]
pub(crate) async fn native_db_get_deleted_hwm(user_id: i64, thread_id: i64) -> Result<i64, String> {
    super::spawn_login_database(move |conn| {
        read_deleted_hwm(conn, user_id, thread_id)?
            .ok_or_else(|| "thread deletion progress is not initialized".to_string())
    })
    .await
    .map_err(|e| format!("join deleted hwm read: {e}"))?
}

#[tauri::command]
pub(crate) async fn native_db_apply_deleted_messages(
    user_id: i64,
    thread_id: i64,
    items: Vec<Value>,
    hwm: i64,
) -> Result<(), String> {
    let work = super::capture_database_work()?;
    apply_deleted_messages(work, user_id, thread_id, items, hwm).await
}

/// A tombstone drain applies pages through the login it captured at its start, never the
/// slot's current owner at each page boundary.
pub(super) async fn apply_deleted_messages(
    work: crate::login_connection::DatabaseWork,
    user_id: i64,
    thread_id: i64,
    items: Vec<Value>,
    hwm: i64,
) -> Result<(), String> {
    super::spawn_owned_database(Ok(work), move |conn| {
        if user_id <= 0 || thread_id <= 0 || hwm < 0 {
            return Err("invalid deletion owner, thread or high-water mark".to_string());
        }
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("begin deleted-message write: {e}"))?;
        for item in items {
            let item_thread_id = item
                .get("threadId")
                .and_then(Value::as_i64)
                .ok_or_else(|| "deleted message has no numeric threadId".to_string())?;
            let deletion_seq = item
                .get("deletionSeq")
                .and_then(Value::as_i64)
                .ok_or_else(|| "deleted message has no numeric deletionSeq".to_string())?;
            let message_seq = item
                .get("messageSeq")
                .and_then(Value::as_i64)
                .ok_or_else(|| "deleted message has no numeric messageSeq".to_string())?;
            if item_thread_id != thread_id
                || deletion_seq < 1
                || deletion_seq > hwm
                || message_seq < 1
            {
                return Err("deleted message has invalid coordinates".to_string());
            }
            let reason = item
                .get("type")
                .and_then(Value::as_str)
                .ok_or_else(|| "deleted message has no deletion type".to_string())?;
            store_message_deletion(&tx, user_id, thread_id, message_seq, reason)?;
        }
        let updated = tx
            .execute(
                "UPDATE threads SET deleted_hwm=MAX(deleted_hwm,?3)
                 WHERE user_id=?1 AND thread_id=?2",
                params![user_id, thread_id, hwm],
            )
            .map_err(|e| format!("advance deleted hwm: {e}"))?;
        if updated != 1 {
            return Err("thread deletion progress is not initialized".to_string());
        }
        tx.commit()
            .map_err(|e| format!("commit deleted-message write: {e}"))
    })
    .await
    .map_err(|e| format!("join deleted-message write: {e}"))?
}

fn update_message_head(
    tx: &rusqlite::Transaction<'_>,
    user_id: i64,
    thread_id: i64,
    incoming: i64,
) -> Result<(), String> {
    if incoming < 0 {
        return Err("known newest message sequence is invalid".to_string());
    }
    let updated = tx
        .execute(
            "UPDATE threads SET message_head=CASE
           WHEN message_head IS NULL THEN ?3 ELSE MAX(message_head,?3) END
         WHERE user_id=?1 AND thread_id=?2",
            params![user_id, thread_id, incoming],
        )
        .map_err(|error| format!("put message head: {error}"))?;
    if updated != 1 {
        return Err("thread message progress is not initialized".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn native_db_get_message(
    session_id: LoginSessionId,
    user_id: i64,
    thread_id: i64,
    seq: i64,
) -> Result<Option<Value>, String> {
    super::spawn_owned_database(history_work(&session_id), move |conn| {
        let value = conn
            .query_row(
                "SELECT payload_json FROM messages
                 WHERE user_id = ?1 AND thread_id = ?2 AND seq = ?3
                   AND COALESCE(json_extract(payload_json, '$.isDeleted'), 0) != 1",
                params![user_id, thread_id, seq],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| format!("get message: {e}"))?;
        value.map(parse_json).transpose()
    })
    .await
    .map_err(|e| format!("join message read: {e}"))?
}

#[tauri::command]
pub(crate) async fn native_db_newest_messages(
    user_id: i64,
    thread_ids: Vec<i64>,
) -> Result<Vec<Value>, String> {
    super::spawn_login_database(move |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT payload_json FROM messages
                 WHERE user_id = ?1 AND thread_id = ?2
                   AND COALESCE(json_extract(payload_json, '$.isDeleted'), 0) != 1
                 ORDER BY seq DESC LIMIT 1",
            )
            .map_err(|e| format!("prepare newest-message query: {e}"))?;
        let mut out = Vec::with_capacity(thread_ids.len());
        for thread_id in thread_ids {
            let value = stmt
                .query_row(params![user_id, thread_id], |row| row.get::<_, String>(0))
                .optional()
                .map_err(|e| format!("query newest message: {e}"))?;
            if let Some(value) = value {
                out.push(parse_json(value)?);
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("join newest-message query: {e}"))?
}

#[tauri::command]
pub(crate) async fn native_db_correct_system_message_profile(
    user_id: i64,
    thread_id: i64,
    seq: i64,
    account: String,
    publisher_namespace_id: i64,
    profile_namespace_id: i64,
    profile_rev: i64,
) -> Result<bool, String> {
    if user_id < 1
        || thread_id < 1
        || seq < 1
        || account.is_empty()
        || publisher_namespace_id < 0
        || profile_namespace_id < 0
        || profile_rev < 1
    {
        return Err("invalid system profile correction".into());
    }
    super::spawn_login_database(move |conn| {
        correct_system_message_profile(
            conn,
            user_id,
            thread_id,
            seq,
            &account,
            publisher_namespace_id,
            profile_namespace_id,
            profile_rev,
        )
    })
    .await
    .map_err(|e| format!("join system profile correction: {e}"))?
}

fn correct_system_message_profile(
    conn: &mut Connection,
    user_id: i64,
    thread_id: i64,
    seq: i64,
    account: &str,
    publisher_namespace_id: i64,
    profile_namespace_id: i64,
    profile_rev: i64,
) -> Result<bool, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin system profile correction: {e}"))?;
    let existing: Option<String> = tx
        .query_row(
            "SELECT payload_json FROM messages WHERE user_id=?1 AND thread_id=?2 AND seq=?3",
            params![user_id, thread_id, seq],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("read system message: {e}"))?;
    let Some(mut message) = existing.map(parse_json).transpose()? else {
        return Ok(false);
    };
    if message.get("contentType").and_then(Value::as_str) != Some("SYSTEM")
        || message.get("isDeleted").and_then(Value::as_bool) == Some(true)
    {
        return Ok(false);
    }
    let participant =
        serde_json::to_string(&(publisher_namespace_id, profile_namespace_id, account))
            .map_err(|e| format!("encode system participant: {e}"))?;
    let revisions = message
        .as_object_mut()
        .ok_or("invalid system message")?
        .entry("localSystemProfileRevs")
        .or_insert_with(|| serde_json::json!({}));
    let map = revisions
        .as_object_mut()
        .ok_or("invalid system profile revisions")?;
    if map.get(&participant).and_then(Value::as_i64) == Some(profile_rev) {
        return Ok(false);
    }
    map.insert(participant, Value::from(profile_rev));
    tx.execute(
        "UPDATE messages SET payload_json=?4 WHERE user_id=?1 AND thread_id=?2 AND seq=?3",
        params![user_id, thread_id, seq, json_text(&message)?],
    )
    .map_err(|e| format!("write system profile correction: {e}"))?;
    tx.commit()
        .map_err(|e| format!("commit system profile correction: {e}"))?;
    Ok(true)
}

#[tauri::command]
pub(crate) async fn native_db_delete_messages_by_thread(
    user_id: i64,
    thread_id: i64,
) -> Result<(), String> {
    let owner = super::login_connections::LOGIN_CONNECTIONS.capture()?;
    tauri::async_runtime::spawn_blocking(move || {
        reset_thread_message_cache(&owner, user_id, thread_id)
    })
    .await
    .map_err(|e| format!("join thread-message delete: {e}"))?
}

fn reset_thread_message_cache(
    owner: &crate::login_connection::LoginConnection,
    user_id: i64,
    thread_id: i64,
) -> Result<(), String> {
    // Independent deletion facts survive body eviction together with the cursor,
    // so an in-flight body cannot resurrect a deletion.
    owner
        .with_database(|conn| {
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|e| format!("begin delete thread messages: {e}"))?;
            tx.execute(
                "DELETE FROM messages WHERE user_id = ?1 AND thread_id = ?2",
                params![user_id, thread_id],
            )
            .map_err(|e| format!("delete thread messages: {e}"))?;
            tx.execute(
                "DELETE FROM message_ranges WHERE user_id = ?1 AND thread_id = ?2",
                params![user_id, thread_id],
            )
            .map_err(|e| format!("delete thread message ranges: {e}"))?;
            tx.execute(
                "DELETE FROM quote_evidence WHERE user_id = ?1 AND thread_id = ?2",
                params![user_id, thread_id],
            )
            .map_err(|e| format!("delete thread quote evidence: {e}"))?;
            // Thread-owned progress outlives disposable message bodies.
            tx.commit()
                .map_err(|e| format!("commit delete thread messages: {e}"))
        })
        .map_err(|e| e.to_string())
}
