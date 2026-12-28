//! Shared native unread projection. Platform badge adapters only render this total.
use rusqlite::Connection;

pub(crate) fn unread_total(conn: &Connection) -> Result<i64, String> {
        // Match conversation-list counts, including muted conversations. The stored
    // counts are server committed; syncing contributes nothing to the badge total.
    conn.query_row(
        "SELECT COALESCE(SUM(MAX(server_unread_count, 0)), 0) FROM threads WHERE thread_feed_id>0",
        [],
        |row| row.get(0),
    ).map_err(|error| format!("read native unread total: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn total_is_account_scoped_and_includes_muted_threads_without_previews() {
        let schema = "CREATE TABLE threads(thread_feed_id INTEGER PRIMARY KEY,
                      server_unread_count INTEGER,muted INTEGER)";
        let conn = Connection::open_in_memory().unwrap();
        assert!(unread_total(&conn).is_err());
        conn.execute_batch(schema).unwrap();
        assert_eq!(unread_total(&conn).unwrap(), 0);
        conn.execute_batch("INSERT INTO threads VALUES(1,8,0),(2,3,1),(0,50,0),(3,-1,0)")
            .unwrap();
        let other = Connection::open_in_memory().unwrap();
        other.execute_batch(schema).unwrap();
        other.execute("INSERT INTO threads VALUES(1,99,0)", []).unwrap();
        assert_eq!(unread_total(&conn).unwrap(), 11);
        conn.execute("UPDATE threads SET server_unread_count=0", []).unwrap();
        assert_eq!(unread_total(&conn).unwrap(), 0);
        assert_eq!(unread_total(&other).unwrap(), 99);
    }
}
