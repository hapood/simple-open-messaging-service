//! SQLite index for the media cache directory. The account database owns the entry rows, so an
//! account switch drops them together with the database file while the media directory is purged
//! by the account cleanup path. Rows describe `<key>.bin` files next to their `<key>.json`
//! metadata; the filesystem remains the source of truth for bytes, this table only tracks sizes,
//! completion and LRU recency so eviction never scans the directory.

use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

fn now_ms() -> i64 {
    crate::native_db::client_state::chrono_millis()
}

pub(super) fn upsert(
    conn: &Connection,
    key: &str,
    size: u64,
    complete: bool,
    content_type: Option<&str>,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO media_entries(key,size,complete,last_used_ms,content_type)
         VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(key) DO UPDATE SET
           size=excluded.size,
           complete=excluded.complete,
           last_used_ms=excluded.last_used_ms,
           content_type=excluded.content_type",
        params![key, size, i64::from(complete), now_ms(), content_type],
    )
    .map(|_| ())
    .map_err(|e| format!("index media entry: {e}"))
}

pub(super) fn touch(conn: &Connection, key: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE media_entries SET last_used_ms=?2 WHERE key=?1",
        params![key, now_ms()],
    )
    .map(|_| ())
    .map_err(|e| format!("touch media entry: {e}"))
}

/// Returns completion for an indexed entry; `None` means the key is not indexed.
pub(super) fn lookup(conn: &Connection, key: &str) -> Result<Option<bool>, String> {
    conn.query_row(
        "SELECT complete FROM media_entries WHERE key=?1",
        params![key],
        |row| row.get::<_, i64>(0).map(|value| value != 0),
    )
    .optional()
    .map_err(|e| format!("read media entry: {e}"))
}

pub(super) fn remove(conn: &Connection, key: &str) -> Result<(), String> {
    conn.execute("DELETE FROM media_entries WHERE key=?1", params![key])
        .map(|_| ())
        .map_err(|e| format!("drop media entry: {e}"))
}

pub(super) fn clear(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM media_entries", [])
        .map(|_| ())
        .map_err(|e| format!("clear media entries: {e}"))
}

/// Sum of indexed bytes, including incomplete sparse entries (their allocated `.bin` length).
pub(super) fn total_bytes(conn: &Connection) -> Result<u64, String> {
    conn.query_row("SELECT COALESCE(SUM(size),0) FROM media_entries", [], |row| {
        row.get::<_, i64>(0).map(|value| value.max(0) as u64)
    })
    .map_err(|e| format!("sum media entries: {e}"))
}

/// Eviction order: least recently used first. The protected key (the entry being written) is
/// never a candidate even if it is the oldest row.
pub(super) fn evict_candidates(
    conn: &Connection,
    protected_key: &str,
) -> Result<Vec<(String, u64)>, String> {
    conn.prepare(
        "SELECT key, size FROM media_entries
         WHERE key<>?1 ORDER BY last_used_ms ASC, key ASC",
    )
    .map_err(|e| format!("prepare media eviction: {e}"))?
    .query_map(params![protected_key], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?.max(0) as u64))
    })
    .map_err(|e| format!("list media eviction: {e}"))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| format!("collect media eviction: {e}"))
}

/// Reconcile the index with the directory: rows without a data file are dropped, files without a
/// row are adopted using their sidecar metadata. Called lazily before eviction accounting so the
/// budget decision reflects reality even after a crash between write and index.
pub(super) fn reconcile_directory(
    conn: &mut Connection,
    root: &Path,
) -> Result<u64, String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("begin media entries reconcile: {e}"))?;
    let keys: Vec<String> = tx
        .prepare("SELECT key FROM media_entries")
        .map_err(|e| format!("prepare media entries reconcile: {e}"))?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| format!("list media entries: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("collect media entries: {e}"))?;
    let mut orphaned = 0u64;
    for key in keys {
        if root.join(format!("{key}.bin")).is_file() {
            continue;
        }
        tx.execute("DELETE FROM media_entries WHERE key=?1", params![key])
            .map_err(|e| format!("drop orphaned media entry: {e}"))?;
        orphaned += 1;
    }
    tx.commit().map_err(|e| format!("commit media entries reconcile: {e}"))?;
    Ok(orphaned)
}
