use base64::Engine;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

#[cfg(target_os = "android")]
use super::capture_database_work;
use super::{contacts, profile_avatars};

/// Resolve only the exact P2P identity selected by this local thread. The Android call surface
/// must never open the Rust-owned SQLite file with the OS SQLite library, which may be older.
/// The display name follows the shared ordering (the same chain as the web `displayThreadName`):
/// thread alias → selected immutable profile name → account; the result is non-empty.
#[cfg(target_os = "android")]
pub(crate) fn read_call_peer(
    thread_id: i64,
    account: &str,
    namespace_id: i64,
) -> Result<Option<Value>, String> {
    if thread_id <= 0 {
        return Ok(None);
    }
    // The JNI thread borrows the admitted login's own connection; it never opens a file.
    let work = capture_database_work()?;
    super::with_owned_database(&work, |conn| {
        read_call_peer_from_connection(conn, thread_id, account, namespace_id)
    })
}

pub(crate) fn read_call_peer_from_connection(
    conn: &rusqlite::Connection,
    thread_id: i64,
    account: &str,
    namespace_id: i64,
) -> Result<Option<Value>, String> {
    let Some(thread) = super::thread_store::read(conn, thread_id)? else {
        return Ok(None);
    };
    if thread["type"] != "P2P" {
        return Ok(None);
    }
    let local_account = thread["account"]
        .as_str()
        .ok_or("call peer account missing")?;
    let local_namespace_id = thread["publisherNamespaceId"]
        .as_i64()
        .ok_or("call peer namespace missing")?;
    // Supplied coordinates are consistency checks against the owner-scoped thread record, never an
    // override of cached identity. An empty account or a negative namespace id means "not supplied"
    // (HELLO recovery may omit them); the cached thread record then supplies identity on its own.
    if (!account.is_empty() && account != local_account)
        || (namespace_id >= 0 && namespace_id != local_namespace_id)
    {
        return Ok(None);
    }
    let account = local_account;
    let namespace_id = local_namespace_id;
    let profile_rev: i64 = conn
        .query_row(
            "SELECT thread_profile_rev FROM threads
         WHERE thread_id=?1 AND kind='P2P'
           AND subject_account=?2 AND authority_namespace_id=?3",
            params![thread_id, account, namespace_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("read call peer revision: {e}"))?
        .ok_or("call peer thread state missing")?;
    let profile = if profile_rev > 0 {
        contacts::read_profile(&conn, namespace_id, 0, account, profile_rev)?
    } else {
        None
    };
    let name = thread["alias"]
        .as_str()
        .filter(|alias| !alias.is_empty())
        .or_else(|| {
            profile
                .as_ref()
                .and_then(|value| value["name"].as_str())
                .filter(|name| !name.is_empty())
        })
        .unwrap_or(account);
    let avatar = profile
        .as_ref()
        .and_then(|value| value["avatarDigest"].as_str())
        .map(|digest| profile_avatars::read(digest))
        .transpose()?
        .flatten()
        .and_then(|bytes| {
            let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                "image/png"
            } else if bytes.starts_with(b"\xff\xd8\xff") {
                "image/jpeg"
            } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
                "image/webp"
            } else {
                return None;
            };
            Some(format!(
                "data:{mime};base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            ))
        });
    Ok(Some(json!({
        "name": name,
        "avatarDataUrl": avatar,
        // Resolved identity facts (the thread record's values, which supplied-or-validated
        // the caller's input). The call domain derives the notification tile color from these.
        "account": account,
        "namespaceId": namespace_id,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn call_peer_requires_local_thread_and_exact_address() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE profile_namespaces(publisher_namespace_id INTEGER,
               profile_namespace_id INTEGER,domain TEXT,
               PRIMARY KEY(publisher_namespace_id,profile_namespace_id));
             INSERT INTO profile_namespaces VALUES(1,1,'remote.test');",
        )
        .unwrap();
        conn.execute_batch(super::super::thread_store::SCHEMA)
            .unwrap();
        conn.execute_batch(super::super::thread_store::PREVIEW_SCHEMA)
            .unwrap();
        conn.execute_batch(super::super::group_meta_store::SCHEMA)
            .unwrap();
        conn.execute_batch(super::super::thread_resource_sync::SCHEMA)
            .unwrap();
        super::super::thread_store::insert(
            &conn,
            &serde_json::from_value::<super::super::attention::ThreadFeedSnapshot>(json!({
                "type":"P2P","threadId":7,"publisherNamespaceId":1,"profileAccount":"bob",
                "selfMentionNamespaceId":null,"role":null,
                "threadFeedId":1,"threadOrderId":1,"muted":false,"pinned":false,"pinnedAt":null,
                "conversationState":"ACTIVE","blocked":false,"alias":null,
                "profileRev":0,"messageEndSeq":0,"joinRequestEndFeedId":0,"joinRequestReadFeedId":0,
                "groupInviteEndFeedId":0,"lastReadSeq":0,"announcementReadFeedId":0,
                "unreadCount":0,"previews":[],"notificationPreviews":[]
            }))
            .unwrap(),
            0,
        )
        .unwrap();
        assert_eq!(
            read_call_peer_from_connection(&conn, 7, "bob", 1)
                .unwrap()
                .unwrap()["name"],
            "bob"
        );
        assert_eq!(
            read_call_peer_from_connection(&conn, 7, "", -1)
                .unwrap()
                .unwrap()["name"],
            "bob",
        );
        assert!(read_call_peer_from_connection(&conn, 7, "alice", -1)
            .unwrap()
            .is_none());
        assert!(read_call_peer_from_connection(&conn, 8, "", -1)
            .unwrap()
            .is_none());
        assert!(read_call_peer_from_connection(&conn, 7, "bob", 2)
            .unwrap()
            .is_none());
        assert!(read_call_peer_from_connection(&conn, 8, "bob", 1)
            .unwrap()
            .is_none());
    }

    #[test]
    fn call_peer_name_prefers_alias_over_profile_and_account() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE profile_namespaces(publisher_namespace_id INTEGER,
               profile_namespace_id INTEGER,domain TEXT,
               PRIMARY KEY(publisher_namespace_id,profile_namespace_id));",
        )
        .unwrap();
        conn.execute_batch(super::super::thread_store::SCHEMA)
            .unwrap();
        conn.execute_batch(super::super::thread_store::PREVIEW_SCHEMA)
            .unwrap();
        conn.execute_batch(super::super::group_meta_store::SCHEMA)
            .unwrap();
        conn.execute_batch(super::super::thread_resource_sync::SCHEMA)
            .unwrap();
        let thread = serde_json::from_value::<super::super::attention::ThreadFeedSnapshot>(json!({
            "type":"P2P","threadId":7,"publisherNamespaceId":1,"profileAccount":"bob",
            "selfMentionNamespaceId":null,"role":null,
            "threadFeedId":1,"threadOrderId":1,"muted":false,"pinned":false,"pinnedAt":null,
            "conversationState":"ACTIVE","blocked":false,"alias":null,
            "profileRev":0,"messageEndSeq":0,"joinRequestEndFeedId":0,"joinRequestReadFeedId":0,
            "groupInviteEndFeedId":0,"lastReadSeq":0,"announcementReadFeedId":0,
            "unreadCount":0,"previews":[],"notificationPreviews":[]
        }))
        .unwrap();
        super::super::thread_store::insert(&conn, &thread, 0).unwrap();
        // No selected profile and no alias: renderer-supplied names are not a source of truth.
        assert_eq!(
            read_call_peer_from_connection(&conn, 7, "", -1)
                .unwrap()
                .unwrap()["name"],
            "bob"
        );
        // Alias is an account preference committed by the thread-feed owner.
        conn.execute(
            "UPDATE threads SET alias='Best Friend' WHERE thread_id=7",
            [],
        )
        .unwrap();
        assert_eq!(
            read_call_peer_from_connection(&conn, 7, "", -1)
                .unwrap()
                .unwrap()["name"],
            "Best Friend"
        );
        conn.execute_batch(
            "CREATE TABLE profiles(publisher_namespace_id INTEGER,
               profile_namespace_id INTEGER,account TEXT,profile_rev INTEGER,
               name TEXT,avatar_digest TEXT,bio TEXT);
             INSERT INTO profiles VALUES(1,0,'bob',2,'Selected Bob',NULL,'Selected bio');
             INSERT INTO profiles VALUES(1,1,'bob',2,'Wrong namespace',NULL,'');
             INSERT INTO profiles VALUES(1,0,'bob',3,'Newer revision',NULL,'');
             UPDATE threads SET thread_profile_rev=2,alias=NULL WHERE thread_id=7;",
        )
        .unwrap();
        assert_eq!(
            read_call_peer_from_connection(&conn, 7, "bob", 1)
                .unwrap()
                .unwrap()["name"],
            "Selected Bob"
        );
        let mut presentation = super::super::thread_store::read(&conn, 7)
            .unwrap()
            .unwrap();
        super::super::thread_store::apply_selected_profile(&conn, 7, &mut presentation)
            .unwrap();
        assert_eq!(presentation["profile"]["name"], "Selected Bob");
        assert_eq!(presentation["profile"]["bio"], "Selected bio");
        conn.execute(
            "UPDATE threads SET thread_profile_rev=4 WHERE thread_id=7",
            [],
        )
        .unwrap();
        assert_eq!(
            read_call_peer_from_connection(&conn, 7, "bob", 1)
                .unwrap()
                .unwrap()["name"],
            "bob"
        );
    }
}
