use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileNamespacePair {
    pub(crate) publisher_namespace_id: i64,
    pub(crate) profile_namespace_id: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileNamespaceEntry {
    pub(crate) publisher_namespace_id: i64,
    pub(crate) profile_namespace_id: i64,
    pub(crate) domain: Option<String>,
    pub(crate) root_public_key: Option<String>,
    pub(crate) update_feed_id: i64,
    pub(crate) expired: bool,
    pub(crate) status: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileNamespaceBinding {
    pub(crate) publisher_namespace_id: i64,
    pub(crate) profile_namespace_id: i64,
    pub(crate) domain: Option<String>,
    pub(crate) root_public_key: Option<String>,
    pub(crate) update_feed_id: i64,
    pub(crate) change_seq: i64,
    pub(crate) expired: bool,
    pub(crate) status: String,
    pub(crate) refreshed_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileNamespaceChange {
    pub(crate) publisher_namespace_id: i64,
    pub(crate) profile_namespace_id: i64,
    pub(crate) change_id: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileTombKey {
    pub(crate) publisher_namespace_id: i64,
    pub(crate) profile_namespace_id: i64,
    pub(crate) account: String,
}

fn validate_pair(pair: &ProfileNamespacePair) -> Result<(), String> {
    if pair.publisher_namespace_id < 0 || pair.profile_namespace_id < 0 {
        return Err("profile namespace pair must be non-negative".into());
    }
    Ok(())
}

fn validate_entry(entry: &ProfileNamespaceEntry) -> Result<(), String> {
    validate_pair(&ProfileNamespacePair {
        publisher_namespace_id: entry.publisher_namespace_id,
        profile_namespace_id: entry.profile_namespace_id,
    })?;
    if entry.update_feed_id < 0 {
        return Err("profile namespace update feed id must be non-negative".into());
    }
    if !matches!(entry.status.as_str(), "ACTIVE" | "ARCHIVED") {
        return Err("invalid profile namespace status".into());
    }
    if entry.domain.as_deref() == Some("") {
        return Err("profile namespace domain must be null or non-empty".into());
    }
    if entry.root_public_key.as_deref() == Some("") {
        return Err("profile namespace root public key must be null or non-empty".into());
    }
    Ok(())
}

pub(super) fn read_bindings(
    conn: &Connection,
    pairs: &[ProfileNamespacePair],
) -> Result<Vec<ProfileNamespaceBinding>, String> {
    let mut rows = Vec::with_capacity(pairs.len());
    for pair in pairs {
        validate_pair(pair)?;
        let binding = conn
            .query_row(
                "SELECT domain,root_public_key,update_feed_id,change_seq,expired,status,refreshed_at
                 FROM profile_namespaces
                 WHERE publisher_namespace_id=?1 AND profile_namespace_id=?2",
                params![
                    pair.publisher_namespace_id,
                    pair.profile_namespace_id
                ],
                |row| {
                    Ok(ProfileNamespaceBinding {
                        publisher_namespace_id: pair.publisher_namespace_id,
                        profile_namespace_id: pair.profile_namespace_id,
                        domain: row.get(0)?,
                        root_public_key: row.get(1)?,
                        update_feed_id: row.get(2)?,
                        change_seq: row.get(3)?,
                        expired: row.get(4)?,
                        status: row.get(5)?,
                        refreshed_at: row.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(|error| format!("read profile namespace binding: {error}"))?;
        if let Some(binding) = binding {
            rows.push(binding);
        }
    }
    Ok(rows)
}

pub(super) fn commit_bindings(
    conn: &mut Connection,
    entries: &[ProfileNamespaceEntry],
    round_end: i64,
    refreshed_at: i64,
) -> Result<(), String> {
    if round_end < 0 {
        return Err("profile namespace round end must be non-negative".into());
    }
    for entry in entries {
        validate_entry(entry)?;
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("begin profile namespace binding commit: {error}"))?;
    for entry in entries {
        tx.execute(
            "INSERT INTO profile_namespaces(publisher_namespace_id,profile_namespace_id,domain,root_public_key,
               update_feed_id,change_seq,expired,status,refreshed_at
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT(publisher_namespace_id,profile_namespace_id) DO UPDATE SET
               domain=excluded.domain,
               root_public_key=excluded.root_public_key,
               update_feed_id=excluded.update_feed_id,
               change_seq=MAX(profile_namespaces.change_seq,excluded.change_seq),
               expired=excluded.expired,
               status=excluded.status,
               refreshed_at=excluded.refreshed_at
             WHERE profile_namespaces.change_seq <= excluded.change_seq
               AND profile_namespaces.update_feed_id <= excluded.update_feed_id",
            params![
                entry.publisher_namespace_id,
                entry.profile_namespace_id,
                entry.domain,
                entry.root_public_key,
                entry.update_feed_id,
                round_end,
                entry.expired,
                entry.status,
                refreshed_at,
            ],
        )
        .map_err(|error| format!("commit profile namespace binding: {error}"))?;
    }
    tx.commit()
        .map_err(|error| format!("finish profile namespace binding commit: {error}"))
}

/// Apply one change-feed page and advance the durable change-feed cursor in
/// the same transaction, so the facts (expiry + cursor) commit atomically,
/// mirroring the browser executor's single IndexedDB transaction. The cursor
/// only ever moves forward; a replayed page changes no rows and no cursor.
pub(super) fn apply_changes_with_checkpoint(
    conn: &mut Connection,
    items: &[ProfileNamespaceChange],
    checkpoint: Option<i64>,
) -> Result<Vec<ProfileNamespacePair>, String> {
    for item in items {
        validate_pair(&ProfileNamespacePair {
            publisher_namespace_id: item.publisher_namespace_id,
            profile_namespace_id: item.profile_namespace_id,
        })?;
        if item.change_id < 0 {
            return Err("profile namespace change id must be non-negative".into());
        }
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("begin profile namespace change commit: {error}"))?;
    let mut touched = Vec::with_capacity(items.len());
    for item in items {
        let changed = tx
            .execute(
                "INSERT INTO profile_namespaces(publisher_namespace_id,profile_namespace_id,domain,root_public_key,
                   update_feed_id,change_seq,expired,status,refreshed_at
                 ) VALUES(?1,?2,NULL,NULL,0,?3,1,'ACTIVE',0)
                 ON CONFLICT(publisher_namespace_id,profile_namespace_id) DO UPDATE SET
                   change_seq=excluded.change_seq,expired=1
                 WHERE profile_namespaces.change_seq < excluded.change_seq
                    OR (profile_namespaces.change_seq = excluded.change_seq
                        AND profile_namespaces.expired = 0)",
                params![
                    item.publisher_namespace_id,
                    item.profile_namespace_id,
                    item.change_id,
                ],
            )
            .map_err(|error| format!("apply profile namespace change: {error}"))?;
        if changed != 0 {
            touched.push(ProfileNamespacePair {
                publisher_namespace_id: item.publisher_namespace_id,
                profile_namespace_id: item.profile_namespace_id,
            });
        }
    }
    if let Some(checkpoint) = checkpoint {
        if checkpoint < 0 {
            return Err("profile namespace checkpoint must be non-negative".into());
        }
        tx.execute(
            "INSERT INTO account_state(singleton,profile_namespace_change_end_id) VALUES(1,?1)
             ON CONFLICT(singleton) DO UPDATE SET
               profile_namespace_change_end_id=
                 MAX(COALESCE(account_state.profile_namespace_change_end_id,0),excluded.profile_namespace_change_end_id)
             WHERE account_state.profile_namespace_change_end_id IS NULL
                OR account_state.profile_namespace_change_end_id < excluded.profile_namespace_change_end_id",
            params![checkpoint],
        )
        .map_err(|error| format!("advance profile namespace cursor: {error}"))?;
    }
    tx.commit()
        .map_err(|error| format!("finish profile namespace change commit: {error}"))?;
    Ok(touched)
}

pub(super) fn write_namespace_tomb(
    conn: &Connection,
    pair: &ProfileNamespacePair,
    created_at: i64,
) -> Result<(), String> {
    validate_pair(pair)?;
    conn.execute(
        "INSERT INTO profile_namespace_tombs(publisher_namespace_id,profile_namespace_id,created_at
         ) VALUES(?1,?2,?3)
         ON CONFLICT(publisher_namespace_id,profile_namespace_id) DO UPDATE SET
           created_at=MAX(profile_namespace_tombs.created_at,excluded.created_at)",
        params![
            pair.publisher_namespace_id,
            pair.profile_namespace_id,
            created_at
        ],
    )
    .map_err(|error| format!("write profile namespace tomb: {error}"))?;
    Ok(())
}

pub(super) fn write_profile_tomb(
    conn: &Connection,
    key: &ProfileTombKey,
    created_at: i64,
) -> Result<(), String> {
    validate_pair(&ProfileNamespacePair {
        publisher_namespace_id: key.publisher_namespace_id,
        profile_namespace_id: key.profile_namespace_id,
    })?;
    if key.account.is_empty() {
        return Err("profile tomb account must be non-empty".into());
    }
    conn.execute(
        "INSERT INTO profile_tombs(publisher_namespace_id,profile_namespace_id,account,created_at
         ) VALUES(?1,?2,?3,?4)
         ON CONFLICT(publisher_namespace_id,profile_namespace_id,account) DO UPDATE SET
           created_at=MAX(profile_tombs.created_at,excluded.created_at)",
        params![
            key.publisher_namespace_id,
            key.profile_namespace_id,
            key.account,
            created_at
        ],
    )
    .map_err(|error| format!("write profile tomb: {error}"))?;
    Ok(())
}

/// Read the display domain for one exact namespace binding. Domain is nullable
/// because unresolved and archived bindings may legitimately have no display value.
pub(super) fn display_domain(
    conn: &Connection,
    publisher_namespace_id: i64,
    profile_namespace_id: i64,
) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT domain FROM profile_namespaces
         WHERE publisher_namespace_id=?1 AND profile_namespace_id=?2",
        params![publisher_namespace_id, profile_namespace_id],
        |row| row.get(0),
    )
    .optional()
    .map(|domain| domain.flatten().filter(|value: &String| !value.is_empty()))
    .map_err(|error| format!("read profile namespace display domain: {error}"))
}

#[tauri::command]
pub(crate) async fn native_db_profile_namespace_bindings(
    pairs: Vec<ProfileNamespacePair>,
) -> Result<Vec<ProfileNamespaceBinding>, String> {
    super::spawn_login_database(move |conn| read_bindings(conn, &pairs))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn native_db_commit_profile_namespace_bindings(
    entries: Vec<ProfileNamespaceEntry>,
    round_end: i64,
) -> Result<(), String> {
    super::spawn_login_database(move |mut conn| {
        commit_bindings(
            &mut conn,
            &entries,
            round_end,
            super::client_state::chrono_millis(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn native_db_apply_profile_namespace_changes(
    items: Vec<ProfileNamespaceChange>,
    checkpoint: Option<i64>,
) -> Result<Vec<ProfileNamespacePair>, String> {
    super::spawn_login_database(move |conn| {
        apply_changes_with_checkpoint(conn, &items, checkpoint)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn native_db_write_profile_namespace_tomb(
    pair: ProfileNamespacePair,
) -> Result<(), String> {
    super::spawn_login_database(move |conn| {
        write_namespace_tomb(conn, &pair, super::client_state::chrono_millis())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn native_db_write_profile_tomb(
    key: ProfileTombKey,
) -> Result<(), String> {
    super::spawn_login_database(move |conn| {
        write_profile_tomb(conn, &key, super::client_state::chrono_millis())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE profile_namespaces (
               publisher_namespace_id INTEGER NOT NULL,
               profile_namespace_id INTEGER NOT NULL,
               domain TEXT,
               root_public_key TEXT,
               update_feed_id INTEGER NOT NULL,
               change_seq INTEGER NOT NULL,
               expired INTEGER NOT NULL CHECK(expired IN (0,1)),
               status TEXT NOT NULL CHECK(status IN ('ACTIVE','ARCHIVED')),
               refreshed_at INTEGER NOT NULL,
               PRIMARY KEY(publisher_namespace_id,profile_namespace_id)
             );
             CREATE TABLE profile_namespace_tombs (
               publisher_namespace_id INTEGER NOT NULL,
               profile_namespace_id INTEGER NOT NULL,
               created_at INTEGER NOT NULL,
               PRIMARY KEY(publisher_namespace_id,profile_namespace_id)
             );
             CREATE TABLE profile_tombs (
               publisher_namespace_id INTEGER NOT NULL,
               profile_namespace_id INTEGER NOT NULL,
               account TEXT NOT NULL,
               created_at INTEGER NOT NULL,
               PRIMARY KEY(publisher_namespace_id,profile_namespace_id,account)
             );
             CREATE TABLE account_state (
               singleton INTEGER PRIMARY KEY CHECK(singleton=1),
               profile_namespace_change_end_id INTEGER CHECK(profile_namespace_change_end_id >= 0)
             );
             CREATE TABLE profiles (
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
        conn
    }

    fn entry(publisher: i64, profile: i64, domain: &str, feed: i64) -> ProfileNamespaceEntry {
        ProfileNamespaceEntry {
            publisher_namespace_id: publisher,
            profile_namespace_id: profile,
            domain: Some(domain.into()),
            root_public_key: Some(format!("key-{publisher}-{profile}")),
            update_feed_id: feed,
            expired: false,
            status: "ACTIVE".into(),
        }
    }

    #[test]
    fn native_profile_namespace_bindings_keep_exact_pairs_and_real_domains() {
        let mut conn = database();
        commit_bindings(
            &mut conn,
            &[
                entry(0, 0, "chat.example.test", 3),
                entry(7, 0, "shared.example.test", 4),
                entry(8, 2, "shared.example.test", 5),
            ],
            9,
            100,
        )
        .unwrap();
        let rows = read_bindings(
            &conn,
            &[
                ProfileNamespacePair {
                    publisher_namespace_id: 0,
                    profile_namespace_id: 0,
                },
                ProfileNamespacePair {
                    publisher_namespace_id: 8,
                    profile_namespace_id: 2,
                },
            ],
        )
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].domain.as_deref(), Some("chat.example.test"));
        assert_eq!(rows[1].domain.as_deref(), Some("shared.example.test"));
    }

    #[test]
    fn native_profile_namespace_binding_rejects_older_coordinates() {
        let mut conn = database();
        commit_bindings(&mut conn, &[entry(7, 2, "new.test", 8)], 10, 100).unwrap();
        commit_bindings(&mut conn, &[entry(7, 2, "old-change.test", 9)], 9, 200).unwrap();
        commit_bindings(&mut conn, &[entry(7, 2, "old-feed.test", 7)], 10, 300).unwrap();
        let current = read_bindings(
            &conn,
            &[ProfileNamespacePair {
                publisher_namespace_id: 7,
                profile_namespace_id: 2,
            }],
        )
        .unwrap()
        .remove(0);
        assert_eq!(current.domain.as_deref(), Some("new.test"));
        assert_eq!((current.change_seq, current.update_feed_id), (10, 8));

        commit_bindings(&mut conn, &[entry(7, 2, "equal.test", 8)], 10, 400).unwrap();
        let equal = read_bindings(
            &conn,
            &[ProfileNamespacePair {
                publisher_namespace_id: 7,
                profile_namespace_id: 2,
            }],
        )
        .unwrap()
        .remove(0);
        assert_eq!(equal.domain.as_deref(), Some("equal.test"));
        assert_eq!(equal.refreshed_at, 400);
    }

    #[test]
    fn native_profile_namespace_archives_without_losing_binding() {
        let mut conn = database();
        let mut archived = entry(7, 2, "archive.example.test", 8);
        archived.status = "ARCHIVED".into();
        commit_bindings(&mut conn, &[archived], 10, 100).unwrap();
        let row = read_bindings(
            &conn,
            &[ProfileNamespacePair {
                publisher_namespace_id: 7,
                profile_namespace_id: 2,
            }],
        )
        .unwrap()
        .remove(0);
        assert_eq!(row.status, "ARCHIVED");
        assert!(!row.expired);
        assert_eq!(row.domain.as_deref(), Some("archive.example.test"));
        assert_eq!(row.root_public_key.as_deref(), Some("key-7-2"));
    }

    #[test]
    fn native_profile_namespace_changes_expire_only_current_or_newer_rows() {
        let mut conn = database();
        commit_bindings(&mut conn, &[entry(7, 2, "current.test", 8)], 10, 100).unwrap();
        let stale = apply_changes_with_checkpoint(
            &mut conn,
            &[ProfileNamespaceChange {
                publisher_namespace_id: 7,
                profile_namespace_id: 2,
                change_id: 9,
            }],
            None,
        )
        .unwrap();
        assert!(stale.is_empty());
        let touched = apply_changes_with_checkpoint(
            &mut conn,
            &[ProfileNamespaceChange {
                publisher_namespace_id: 7,
                profile_namespace_id: 2,
                change_id: 11,
            }],
            None,
        )
        .unwrap();
        assert_eq!(touched.len(), 1);
        let row = read_bindings(
            &conn,
            &[ProfileNamespacePair {
                publisher_namespace_id: 7,
                profile_namespace_id: 2,
            }],
        )
        .unwrap()
        .remove(0);
        assert!(row.expired);
        assert_eq!(row.change_seq, 11);
        assert_eq!(row.domain.as_deref(), Some("current.test"));
        let replay = apply_changes_with_checkpoint(
            &mut conn,
            &[ProfileNamespaceChange {
                publisher_namespace_id: 7,
                profile_namespace_id: 2,
                change_id: 11,
            }],
            None,
        )
        .unwrap();
        assert!(replay.is_empty());
    }

    #[test]
    fn native_profile_tombs_are_sparse_and_do_not_delete_cached_content() {
        let mut conn = database();
        commit_bindings(&mut conn, &[entry(7, 2, "current.test", 8)], 10, 100).unwrap();
        conn.execute(
            "INSERT INTO profiles VALUES(7,2,'alice',3,'Alice',NULL,'bio')",
            [],
        )
        .unwrap();
        let pair = ProfileNamespacePair {
            publisher_namespace_id: 7,
            profile_namespace_id: 2,
        };
        write_namespace_tomb(&conn, &pair, 200).unwrap();
        write_profile_tomb(
            &conn,
            &ProfileTombKey {
                publisher_namespace_id: 7,
                profile_namespace_id: 2,
                account: "alice".into(),
            },
            200,
        )
        .unwrap();
        write_profile_tomb(
            &conn,
            &ProfileTombKey {
                publisher_namespace_id: 7,
                profile_namespace_id: 2,
                account: "alice".into(),
            },
            100,
        )
        .unwrap();
        let counts: (i64, i64, i64) = conn
            .query_row(
                "SELECT
                   (SELECT COUNT(*) FROM profile_namespaces),
                   (SELECT COUNT(*) FROM profiles),
                   (SELECT created_at FROM profile_tombs)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(counts, (1, 1, 200));
    }

    #[test]
    fn native_profile_namespace_checkpoint_advances_monotonically_with_facts() {
        let mut conn = database();
        conn.execute("INSERT INTO account_state(singleton) VALUES(1)", [])
            .unwrap();
        let change = |id: i64| ProfileNamespaceChange {
            publisher_namespace_id: 7,
            profile_namespace_id: 2,
            change_id: id,
        };
        apply_changes_with_checkpoint(&mut conn, &[change(5)], Some(5)).unwrap();
        // A replayed page with an older checkpoint moves no cursor and no row.
        let replayed = apply_changes_with_checkpoint(&mut conn, &[change(5)], Some(4)).unwrap();
        assert!(replayed.is_empty());
        let cursor: i64 = conn
            .query_row(
                "SELECT profile_namespace_change_end_id FROM account_state WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cursor, 5);
        // The cursor materializes the account row when it does not exist yet.
        let mut other_conn = database();
        apply_changes_with_checkpoint(&mut other_conn, &[change(6)], Some(6)).unwrap();
        let other: i64 = other_conn
            .query_row(
                "SELECT profile_namespace_change_end_id FROM account_state WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(other, 6);
    }
}
