use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::Value;

use super::client_state::{apply_state_feed_page_with_resume, ClientStateFeedItem};
use super::{capture_database_work, spawn_owned_database};
use crate::{login_request::LoginRequest, ServerSessionState};

// This lane owns the persisted state-feed cursor. Network waits do not hold the cache-lifetime lock.
static STATE_FEED_SYNC: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    mode: String,
    items: Vec<ClientStateFeedItem>,
    scanned_through: i64,
    state_feed_end_id: i64,
    has_more: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Recovery {
    resume_after: i64,
    resume_before: i64,
}

#[derive(Deserialize)]
struct Envelope {
    code: i32,
    data: Option<Value>,
}

fn friend_request_mark(conn: &Connection, user_id: i64) -> Result<Option<(i64, i64)>, String> {
    match conn.query_row(
        "SELECT intent_request_end_id,intent_request_read_id,intent_request_optimistic_read_id FROM account_state WHERE user_id=?1",
        [user_id],
        |row| Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, Option<i64>>(1)?, row.get::<_, Option<i64>>(2)?)),
    ).optional().map_err(|error| error.to_string())? {
        Some((Some(end), Some(read), optimistic)) => Ok(Some((end, read.max(optimistic.unwrap_or(0))))),
        Some((None, None, _)) | None => Ok(None),
        Some(_) => Err("incomplete friend request head".into()),
    }
}

fn cursor(conn: &Connection, user_id: i64) -> Result<(i64, Option<i64>, i64), String> {
    let (cursor, full_through, target) = conn
        .query_row(
            "SELECT COALESCE(state_feed_id,0),state_feed_full_through,state_feed_target
         FROM account_state WHERE user_id=?1",
            [user_id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Option<i64>>(1)?, row.get::<_, i64>(2)?)),
        )
        .optional()
        .map_err(|e| format!("read state-feed coordinates: {e}"))?
        .unwrap_or((0, None, 0));
    if cursor < 0 || target < 0 || full_through.is_some_and(|boundary| boundary < 0) {
        return Err("invalid state-feed cursor or full boundary".into());
    }
    Ok((cursor, full_through, target))
}

async fn retain_target(work: &crate::login_connection::DatabaseWork, user_id: i64, target: i64) -> Result<(), String> {
    if target < 0 { return Err("invalid state-feed target".into()); }
    spawn_owned_database(Ok(work.clone()), move |conn| {
        conn.execute(
            "INSERT INTO account_state(user_id,state_feed_target) VALUES(?1,?2)
             ON CONFLICT(user_id) DO UPDATE SET state_feed_target=MAX(state_feed_target,excluded.state_feed_target)",
            rusqlite::params![user_id, target],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }).await.map_err(|e| e.to_string())?
}

fn validate(page: &Page, mode: &str, after: i64, through: i64) -> Result<(), String> {
    if page.mode != mode
        || page.scanned_through <= after
        || page.scanned_through > through
        || page.state_feed_end_id < page.scanned_through
        || (page.has_more && page.scanned_through >= through)
        || page.items.iter().any(|item| {
            item.feed_id
                .is_none_or(|id| id <= after || id > page.scanned_through)
        })
        || page
            .items
            .windows(2)
            .any(|pair| pair[0].feed_id >= pair[1].feed_id)
    {
        return Err("invalid state-feed page".into());
    }
    Ok(())
}

/// Consume one native state-feed wake. Rust fetches and validates pages before atomically applying
/// each page with its cursor. A concurrent wake observes the new cursor after this lane finishes.
pub(crate) fn synchronize(
    proxy: &ServerSessionState,
    user_id: i64,
    boundary: super::attention::FeedBoundary<i64>,
) -> impl std::future::Future<Output = Result<i64, String>> + Send + 'static {
    // Capture before returning a future: callers may schedule/poll it after the login changes.
    let intent = (|| {
        if user_id <= 0 || matches!(boundary, super::attention::FeedBoundary::Through(value) if value < 0) {
            return Err("invalid state-feed target".to_string());
        }
        let (work, request) = match crate::realtime::WORK_RUN.try_with(|run| run.login_request()) {
            Ok(intent) => intent?,
            Err(_) => {
                let work = capture_database_work()?;
                let request = LoginRequest::capture(proxy, work.owner().clone())?;
                (work, request)
            }
        };
        work.assert_current().map_err(|e| e.to_string())?;
        Ok((work, request))
    })();
    async move {
        let (work, request) = intent?;
        synchronize_owned(work, request, user_id, boundary).await
    }
}

/// A caller coordinating several feeds passes its original binding instead of recapturing globals.
pub(crate) async fn synchronize_owned(
    work: crate::login_connection::DatabaseWork,
    mut request: LoginRequest,
    user_id: i64,
    boundary: super::attention::FeedBoundary<i64>,
) -> Result<i64, String> {
    if user_id <= 0 || matches!(boundary, super::attention::FeedBoundary::Through(value) if value < 0) {
        return Err("invalid state-feed target".into());
    }
    work.assert_current().map_err(|e| e.to_string())?;
    request.assert_owner(work.owner())?;
    let cancellation = work.cancellation();
    let _lane = tokio::select! {
        biased;
        _ = cancellation.cancelled() => {
            work.assert_current().map_err(|e| e.to_string())?;
            return Err("native cache work superseded".into());
        },
        lane = STATE_FEED_SYNC.lock() => lane,
    };
    work.assert_current().map_err(|e| e.to_string())?;
    let (mut after, persisted_full, persisted_target) =
        spawn_owned_database(Ok(work.clone()), move |conn| cursor(conn, user_id))
            .await
            .map_err(|e| format!("join state-feed cursor read: {e}"))??;
    let mut target = match boundary {
        super::attention::FeedBoundary::Through(value) => value,
        super::attention::FeedBoundary::Poll => {
    // A headless poll discovers the current boundary without inventing a feed
    // coordinate or treating a cached cursor as evidence that the server is caught up.
        let response = tokio::select! { biased;
            _ = cancellation.cancelled() => return Err("native login superseded".into()),
            response = request.get("/api/v1/user/state-feed?mode=delta&after=0&through=0&take=1".into()) => response?,
        };
        if !(200..300).contains(&response.status) { return Err(format!("state-feed head HTTP {}", response.status)); }
        let envelope: Envelope = serde_json::from_str(&response.body).map_err(|e| e.to_string())?;
        if envelope.code != 0 { return Err(format!("state-feed head business code {}", envelope.code)); }
        let page: Page = serde_json::from_value(envelope.data.ok_or("missing state-feed head")?).map_err(|e| e.to_string())?;
        if page.state_feed_end_id < 0 || page.scanned_through != 0 || !page.items.is_empty() || page.has_more { return Err("invalid state-feed head".into()); }
        page.state_feed_end_id
        }
    };
    target = target.max(persisted_target);
    retain_target(&work, user_id, target).await?;
    let mut full_through = persisted_full.or_else(|| (after == 0 && target > 0).then_some(target));
    target = target.max(full_through.unwrap_or(0));
    let mut recovery_attempted = false;
    while after < target {
        work.assert_current().map_err(|e| e.to_string())?;
        let full = full_through.is_some_and(|boundary| after < boundary);
        let through = if full { full_through.unwrap() } else { target };
        let mode = if full {
            "full"
        } else {
            "delta"
        };
        let response = tokio::select! {
            biased;
            _ = cancellation.cancelled() => {
                work.assert_current().map_err(|e| e.to_string())?;
                return Err("native cache work superseded".into());
            }
            response = request.get(format!(
                "/api/v1/user/state-feed?mode={mode}&after={after}&through={through}&take=100"
            )) => response?,
        };
        if !(200..300).contains(&response.status) {
            return Err(format!("state-feed HTTP {}", response.status));
        }
        let envelope: Envelope = serde_json::from_str(&response.body)
            .map_err(|e| format!("decode state-feed response: {e}"))?;
        if envelope.code == 30006 {
            if recovery_attempted {
                return Err("state-feed recovery did not progress".into());
            }
            let recovery: Recovery =
                serde_json::from_value(envelope.data.ok_or("missing recovery window")?)
                    .map_err(|e| format!("decode state-feed recovery: {e}"))?;
            if recovery.resume_after < 0 || recovery.resume_before <= recovery.resume_after {
                return Err("invalid state-feed recovery window".into());
            }
            after = recovery.resume_after;
            full_through = Some(recovery.resume_before - 1);
            target = target.max(recovery.resume_before - 1);
            retain_target(&work, user_id, target).await?;
            recovery_attempted = true;
            {
                spawn_owned_database(Ok(work.clone()), move |conn| {
                    apply_state_feed_page_with_resume(
                        conn,
                        user_id,
                        Vec::new(),
                        after,
                        Vec::new(),
                        full_through,
                        Some(target),
                    )
                })
                .await
                .map_err(|e| format!("join state-feed recovery coordinates: {e}"))??;
            }
            continue;
        }
        if envelope.code != 0 {
            return Err(format!("state-feed business code {}", envelope.code));
        }
        let page: Page = serde_json::from_value(envelope.data.ok_or("missing state-feed page")?)
            .map_err(|e| format!("decode state-feed page: {e}"))?;
        validate(&page, mode, after, through)?;
        let scanned = page.scanned_through;
        let head = page.state_feed_end_id;
        let full_marker = full_through;
        let request_head = page.items.iter().any(|item| item.kind == "REQUEST_HEAD");
        let committed_work = work.clone();
        let events = crate::realtime::NativeEvents::for_database_work(None, work.clone());
        let personal_alert = super::spawn_owned_work(work.clone(), move || {
            let alert = super::with_owned_database(&committed_work, |conn| {
                let previous = if request_head { friend_request_mark(conn, user_id)? } else { None };
                apply_state_feed_page_with_resume(
                    conn,
                    user_id,
                    page.items,
                    scanned,
                    Vec::new(),
                    full_marker,
                    Some(head),
                )?;
                if !request_head { return Ok(None); }
                let current = friend_request_mark(conn, user_id)?;
                Ok((previous != current).then(|| current.is_some_and(|(end, _)| end > previous.map(|(end, _)| end).unwrap_or(0))))
            })?;
            // Publish from the commit task, after releasing database locks. Dropping
            // the network awaiter must not hide a page that has already committed.
            let _ = events.emit("soms-sse-event", serde_json::json!({
                "event": "LOCAL_STATE_FEED_COMMITTED",
                "status": 0,
                "message": "local data committed",
                "data": { "userId": user_id, "feedId": scanned },
            }));
            Ok::<_, String>(alert)
        })
        .await
        .map_err(|e| format!("state-feed page commit: {e}"))??;
        if let Some(alert) = personal_alert {
            if let Err(error) = super::notifications::deliver_friend_request(work.clone(), user_id, alert).await {
                log::warn!("friend request notification failed: {error}");
            }
        }
        after = scanned;
        target = target.max(head);
        if !page.has_more && after < through {
            return Err("state-feed response ended before requested boundary".into());
        }
    }
    work.assert_current().map_err(|e| e.to_string())?;
    Ok(after)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(mode: &str, scanned: i64, head: i64, ids: &[i64]) -> Page {
        Page {
            mode: mode.into(),
            scanned_through: scanned,
            state_feed_end_id: head,
            has_more: scanned < head,
            items: ids
                .iter()
                .map(|id| {
                    serde_json::from_value(serde_json::json!({
                        "feedId": id,
                        "type": "REQUEST_HEAD",
                        "body": { "requestEndId": id.to_string(), "requestReadId": "0" },
                    }))
                    .unwrap()
                })
                .collect(),
        }
    }

    #[test]
    fn full_snapshot_boundary_and_target_remain_after_completion() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE settings(key TEXT PRIMARY KEY,value_json TEXT,updated_at INTEGER);").unwrap();
        super::super::create_cache_schema(&conn).unwrap();
        apply_state_feed_page_with_resume(&mut conn, 1, Vec::new(), 1, Vec::new(), Some(3), Some(5))
            .unwrap();
        assert_eq!(cursor(&conn, 1).unwrap(), (1, Some(3), 5));
        apply_state_feed_page_with_resume(&mut conn, 1, Vec::new(), 3, Vec::new(), Some(3), Some(3))
            .unwrap();
        assert_eq!(cursor(&conn, 1).unwrap(), (3, Some(3), 5));
    }

    #[test]
    fn refuses_unordered_and_stalled_state_pages() {
        assert!(validate(&page("delta", 3, 3, &[2, 3]), "delta", 1, 3).is_ok());
        assert!(validate(&page("delta", 3, 3, &[3, 2]), "delta", 1, 3).is_err());
        assert!(validate(&page("delta", 1, 3, &[]), "delta", 1, 3).is_err());
        assert!(validate(&page("full", 3, 3, &[]), "delta", 1, 3).is_err());
    }
}
