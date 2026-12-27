//! Typed conversation projection storage. Wire JSON is decoded at the boundary; no
//! complete conversation object or independent avatar revision is persisted here.
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

pub(super) const SCHEMA: &str = r#"
CREATE TABLE threads (
  user_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL CHECK(thread_id > 0),
  kind TEXT NOT NULL CHECK(kind IN ('P2P', 'GROUP')),
  authority_namespace_id INTEGER NOT NULL CHECK(authority_namespace_id >= 0),
  self_mention_namespace_id INTEGER CHECK(self_mention_namespace_id >= 0),
  subject_account TEXT NOT NULL CHECK(subject_account <> ''),
  thread_feed_id INTEGER NOT NULL CHECK(thread_feed_id > 0),
  thread_order_id INTEGER NOT NULL CHECK(thread_order_id > 0),
  conversation_state TEXT NOT NULL CHECK(conversation_state IN ('ACTIVE','READ_ONLY')),
  blocked INTEGER NOT NULL,
  alias TEXT,
  thread_profile_rev INTEGER NOT NULL CHECK(thread_profile_rev >= 0),
  deleted_hwm INTEGER NOT NULL CHECK(deleted_hwm >= 0),
  join_request_end_feed_id INTEGER NOT NULL,
  join_request_read_feed_id INTEGER NOT NULL,
  group_invite_end_feed_id INTEGER NOT NULL,
  server_last_read_seq INTEGER NOT NULL,
  announcement_read_feed_id INTEGER NOT NULL,
  server_unread_count INTEGER NOT NULL CHECK(server_unread_count >= -1),
  local_read_seq INTEGER NOT NULL,
  muted INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  pinned_at INTEGER,
  role TEXT CHECK(role IN ('OWNER','ADMIN','MEMBER')),
  PRIMARY KEY(user_id,thread_id),
  CHECK(join_request_read_feed_id >= -1 AND
        join_request_read_feed_id <= join_request_end_feed_id),
  CHECK((kind='GROUP' AND subject_account LIKE '!%')
     OR kind='P2P')
);
CREATE UNIQUE INDEX threads_by_feed ON threads(user_id, thread_feed_id);
"#;

pub(super) const PREVIEW_SCHEMA: &str = r#"
CREATE TABLE thread_previews (
  user_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('LIST', 'NOTIFICATION')),
  seq INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  sender_account TEXT NOT NULL,
  sender_namespace_id INTEGER NOT NULL,
  sender_profile_rev INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('LIVE', 'USER_RETRACTION', 'MODERATION_REMOVAL')),
  presentation TEXT,
  PRIMARY KEY (user_id, thread_id, purpose),
  FOREIGN KEY (user_id, thread_id) REFERENCES threads(user_id, thread_id)
    ON DELETE CASCADE
);
"#;

pub(super) fn validate_schema(conn: &Connection) -> Result<(), String> {
    let columns = conn
        .prepare("SELECT name FROM pragma_table_info('threads')")
        .map_err(|e| format!("inspect thread layout: {e}"))?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| format!("read thread layout: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("decode thread layout: {e}"))?;
    let expected = [
        "user_id",
        "thread_id",
        "kind",
        "authority_namespace_id",
        "self_mention_namespace_id",
        "subject_account",
        "thread_feed_id",
        "thread_order_id",
        "conversation_state",
        "blocked",
        "alias",
        "thread_profile_rev",
        "deleted_hwm",
        "join_request_end_feed_id",
        "join_request_read_feed_id",
        "group_invite_end_feed_id",
        "server_last_read_seq",
        "announcement_read_feed_id",
        "server_unread_count",
        "local_read_seq",
        "muted",
        "pinned",
        "pinned_at",
        "role",
    ];
    if columns.iter().map(String::as_str).collect::<Vec<_>>() != expected {
        return Err("incompatible thread layout".into());
    }
    // A purpose column alone does not guarantee that both rows can coexist.
    let preview_columns = conn
        .prepare("SELECT name, pk FROM pragma_table_info('thread_previews') ORDER BY cid")
        .map_err(|e| format!("inspect thread preview layout: {e}"))?
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)?)))
        .map_err(|e| format!("read thread preview layout: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("decode thread preview layout: {e}"))?;
    let expected = [
        ("user_id", 1),
        ("thread_id", 2),
        ("purpose", 3),
        ("seq", 0),
        ("created_at", 0),
        ("sender_account", 0),
        ("sender_namespace_id", 0),
        ("sender_profile_rev", 0),
        ("status", 0),
        ("presentation", 0),
    ];
    if preview_columns.iter().map(|(name, pk)| (name.as_str(), *pk)).ne(expected) {
        return Err("incompatible thread preview layout".into());
    }
    Ok(())
}

/// Initialize a thread row once, from its validated feed snapshot. Existing
/// threads are changed through operation-scoped commits; an INSERT conflict
/// is an invariant error, never an implicit upsert. Mention and preference
/// columns start at their defaults; later page commits own them.
/// Deletion progress starts at zero; resource targets may already exist.
pub(super) fn insert(
    conn: &Connection,
    user_id: i64,
    snapshot: &super::attention::ThreadFeedSnapshot,
    local_read_seq: i32,
) -> Result<(), String> {
    // Structural wire validation lives in `validate_snapshot`; the insert
    // re-checks the identity-defining fields so direct callers cannot poison
    // the durable row.
    if snapshot.thread_id <= 0
        || snapshot.thread_feed_id <= 0
        || snapshot.thread_profile_rev < 0
        || !matches!(snapshot.kind.as_str(), "P2P" | "GROUP")
        || !matches!(snapshot.conversation_state.as_str(), "ACTIVE" | "READ_ONLY")
        || snapshot.subject_account.is_empty()
        || snapshot.authority_namespace_id < 0
        || (snapshot.kind == "P2P" && snapshot.role.is_some())
        || snapshot
            .role
            .as_deref()
            .is_some_and(|role| !matches!(role, "OWNER" | "ADMIN" | "MEMBER"))
    {
        return Err("invalid thread identity".into());
    }
    super::thread_resource_sync::advance(
        conn, user_id, i64::from(snapshot.thread_id), i64::from(snapshot.message_end_seq), 0, "0",
    )?;
    // Every persisted value has its own typed SQLite column; the sender's
    // profile content is deliberately not stored here.
    conn.execute(
        "INSERT INTO threads(user_id,thread_id,kind,authority_namespace_id,
          subject_account,
          thread_feed_id,conversation_state,blocked,alias,thread_profile_rev,
          join_request_end_feed_id,join_request_read_feed_id,group_invite_end_feed_id,
          server_last_read_seq,announcement_read_feed_id,server_unread_count,
          local_read_seq,
          role,self_mention_namespace_id,deleted_hwm,thread_order_id,muted,pinned,pinned_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,
           ?17,?18,?19,0,?20,?21,?22,?23)",
        params![
            user_id,
            snapshot.thread_id,
            snapshot.kind,
            snapshot.authority_namespace_id,
            snapshot.subject_account,
            snapshot.thread_feed_id,
            snapshot.conversation_state,
            snapshot.blocked,
            snapshot.alias,
            snapshot.thread_profile_rev,
            snapshot.join_request_end_feed_id,
            snapshot.join_request_read_feed_id,
            snapshot.group_invite_end_feed_id,
            snapshot.last_read_seq,
            snapshot.announcement_read_feed_id,
            snapshot.unread_count,
            local_read_seq,
            snapshot.role,
            snapshot.self_mention_namespace_id,
            snapshot.thread_order_id,
            snapshot.muted,
            snapshot.pinned,
            snapshot.pinned_at,
        ],
    )
    .map_err(|e| format!("write typed thread: {e}"))?;
    if snapshot.kind == "GROUP" {
        conn.execute(
            "INSERT INTO group_meta(user_id,thread_id) VALUES(?1,?2)",
            params![user_id, snapshot.thread_id],
        )
        .map_err(|e| format!("initialize group meta: {e}"))?;
    }
    Ok(())
}

pub(super) fn read(
    conn: &Connection,
    user_id: i64,
    thread_id: i64,
) -> Result<Option<Value>, String> {
    conn.query_row(
        "SELECT kind,authority_namespace_id,subject_account,
           meta.member_count AS group_member_count,meta.feed_id AS group_meta_feed_id,
           meta.announcement_feed_id AS group_announcement_feed_id,
           meta.announcement_text AS group_announcement_text,
           meta.announcement_created_at AS group_announcement_created_at,
           meta.announcement_origin_created_at AS group_announcement_origin_created_at,
           meta.recovery_through AS group_meta_recovery_through,
           preview.seq AS preview_seq, preview.status AS preview_status,
           preview.created_at AS preview_created_at,muted,pinned,pinned_at,
           CASE preview.status
             WHEN 'LIVE' THEN preview.presentation
           END AS last_message_preview,
           preview.sender_profile_rev AS last_message_sender_profile_rev,
           preview.sender_account AS last_message_sender_account,
           preview.sender_namespace_id AS last_message_sender_namespace_id,
           server_unread_count AS unread_count,local_read_seq,role,
           thread_feed_id,thread_order_id,conversation_state,blocked,alias,thread_profile_rev,
           targets.message_end_seq,
           CASE WHEN kind='GROUP' THEN targets.group_meta_feed_end_id ELSE NULL END AS group_meta_feed_end_id,
           join_request_end_feed_id,join_request_read_feed_id,group_invite_end_feed_id,
           announcement_read_feed_id,self_mention_namespace_id
         FROM threads JOIN thread_resource_sync targets
           ON targets.user_id=threads.user_id AND targets.thread_id=threads.thread_id
         LEFT JOIN group_meta meta
           ON meta.user_id=threads.user_id AND meta.thread_id=threads.thread_id
         LEFT JOIN thread_previews preview
           ON preview.user_id=threads.user_id AND preview.thread_id=threads.thread_id
            AND preview.purpose='LIST'
         WHERE threads.user_id=?1 AND threads.thread_id=?2",
        params![user_id, thread_id], |row| {
            let kind: String = row.get("kind")?;
            let account: String = row.get("subject_account")?;
            let mut item = serde_json::json!({
                "threadId": thread_id, "type": kind, "publisherNamespaceId": row.get::<_, i64>("authority_namespace_id")?,
                "account": account,
                "profile": { "name": account, "bio": "", "avatarDigest": null },
                "visible": true,
                "lastMessageAt": row.get::<_, Option<String>>("preview_created_at")?
                    .as_deref().and_then(super::attention::preview_timestamp_millis),
                "muted": row.get::<_, bool>("muted")?, "pinned": row.get::<_, bool>("pinned")?,
                "pinnedAt": row.get::<_, Option<i64>>("pinned_at")?,
                "lastMessageSeq": row.get::<_, Option<i64>>("preview_seq")?,
                "lastMessageStatus": row.get::<_, Option<String>>("preview_status")?,
                "lastMessagePreview": row.get::<_, Option<String>>("last_message_preview")?.map(|value| serde_json::from_str::<Value>(&value).map_err(|error| rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error)))).transpose()?,
                "lastMessageSenderProfileRev": row.get::<_, Option<i64>>("last_message_sender_profile_rev")?,
                "lastMessageSenderAccount": row.get::<_, Option<String>>("last_message_sender_account")?,
                "lastMessageSenderNamespaceId": row.get::<_, Option<i64>>("last_message_sender_namespace_id")?,
                "unreadCount": row.get::<_, i64>("unread_count")?,
                "lastReadSeq": row.get::<_, i64>("local_read_seq")?,
                "role": row.get::<_, Option<String>>("role")?,
                "threadFeedId": row.get::<_, i64>("thread_feed_id")?,
                "threadOrderId": row.get::<_, i64>("thread_order_id")?,
                "conversationState": row.get::<_, String>("conversation_state")?,
                "blocked": row.get::<_, bool>("blocked")?,
                "alias": row.get::<_, Option<String>>("alias")?,
                "profileRev": row.get::<_, i64>("thread_profile_rev")?,
                "messageEndSeq": row.get::<_, i64>("message_end_seq")?,
                "groupMetaFeedEndId": row.get::<_, Option<String>>("group_meta_feed_end_id")?,
                "joinRequestEndFeedId": row.get::<_, i64>("join_request_end_feed_id")?,
                "joinRequestReadFeedId": row.get::<_, i64>("join_request_read_feed_id")?,
                "groupInviteEndFeedId": row.get::<_, i64>("group_invite_end_feed_id")?,
                "announcementReadFeedId": row.get::<_, i64>("announcement_read_feed_id")?,
                "selfMentionNamespaceId": row.get::<_, Option<i64>>("self_mention_namespace_id")?,
            });
            if kind == "GROUP" {
                item["meta"] = serde_json::json!({
                    "memberCount": row.get::<_, i64>("group_member_count")?,
                    "groupMetaFeedId": row.get::<_, String>("group_meta_feed_id")?,
                    "announcementFeedId": row.get::<_, Option<String>>("group_announcement_feed_id")?,
                    "announcementText": row.get::<_, Option<String>>("group_announcement_text")?,
                    "announcementCreatedAt": row.get::<_, Option<i64>>("group_announcement_created_at")?,
                    "announcementOriginCreatedAt": row.get::<_, Option<i64>>("group_announcement_origin_created_at")?,
                    "recoveryThrough": row.get::<_, Option<String>>("group_meta_recovery_through")?,
                });
            }
            Ok(item)
        }
    ).optional().map_err(|e| format!("read typed thread: {e}"))
}

/// Materialize the exact immutable profile selected by this thread's feed fields.
/// A late presentation write must not override these bytes or change the
/// `thread_profile_rev` stored on the same row.
pub(super) fn apply_selected_profile(
    conn: &Connection,
    user_id: i64,
    thread_id: i64,
    item: &mut Value,
) -> Result<(), String> {
    let selected: Option<(String, String, Option<String>)> = conn
        .query_row(
            "SELECT profile.name,profile.bio,profile.avatar_digest FROM threads state
         JOIN profiles profile ON profile.user_id=state.user_id
           AND profile.account=state.subject_account
           AND profile.publisher_namespace_id=state.authority_namespace_id
           AND profile.profile_namespace_id=0
           AND profile.profile_rev=state.thread_profile_rev
         WHERE state.user_id=?1 AND state.thread_id=?2 AND state.thread_profile_rev>0",
            params![user_id, thread_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("read selected thread profile: {e}"))?;
    let account = item["account"]
        .as_str()
        .ok_or("thread profile account missing")?;
    let (name, bio, avatar_digest) =
        selected.unwrap_or_else(|| (account.to_owned(), String::new(), None));
    item["profile"] = serde_json::json!({
        "name": name, "bio": bio, "avatarDigest": avatar_digest,
    });
    Ok(())
}

#[cfg(test)]
pub(crate) fn insert_test_thread(
    conn: &Connection,
    user_id: i64,
    thread_id: i64,
    tombstone_end: i64,
) {
    let snapshot = serde_json::from_value(serde_json::json!({
        "type": "P2P", "threadId": thread_id, "publisherNamespaceId": 0,
        "selfMentionNamespaceId": 0, "conversationState": "ACTIVE", "blocked": false,
        "role": null, "profileAccount": "peer", "profileRev": 1,
        "threadFeedId": 1, "threadOrderId": 1, "alias": null, "messageEndSeq": 0,
        "muted": false, "pinned": false, "pinnedAt": null,
        "joinRequestEndFeedId": 0, "joinRequestReadFeedId": -1,
        "groupInviteEndFeedId": 0, "lastReadSeq": 0,
        "announcementReadFeedId": 0, "unreadCount": 0, "previews": [], "notificationPreviews": [],
    }))
    .unwrap();
    insert(conn, user_id, &snapshot, 0).unwrap();
    if tombstone_end > 0 {
        super::thread_resource_sync::advance(conn, user_id, thread_id, 0, tombstone_end, "0").unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_schema_requires_both_purposes_in_the_key() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch(PREVIEW_SCHEMA).unwrap();
        validate_schema(&conn).unwrap();
        conn.execute_batch("DROP TABLE thread_previews").unwrap();
        conn.execute_batch(&PREVIEW_SCHEMA.replace(
            "PRIMARY KEY (user_id, thread_id, purpose)",
            "PRIMARY KEY (user_id, thread_id)",
        ))
        .unwrap();
        assert!(validate_schema(&conn).is_err());
    }

    #[test]
    fn stores_presentation_in_columns_without_an_old_avatar_revision() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys=ON;
            CREATE TABLE profile_namespaces(user_id INTEGER,publisher_namespace_id INTEGER,
              profile_namespace_id INTEGER,domain TEXT,
              PRIMARY KEY(user_id,publisher_namespace_id,profile_namespace_id));",
        )
        .unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch(super::super::thread_resource_sync::SCHEMA)
            .unwrap();
        conn.execute_batch(PREVIEW_SCHEMA).unwrap();
        conn.execute_batch(super::super::group_meta_store::SCHEMA)
            .unwrap();
        let input = serde_json::json!({
            "threadId": 7, "type": "GROUP", "publisherNamespaceId": 0,
            "profileAccount": "!room", "profileRev": 3, "role": null,
            "selfMentionNamespaceId": 12,
            "threadFeedId":1,"threadOrderId":1,"conversationState":"ACTIVE","blocked":false,"alias":null,
            "muted":false,"pinned":false,"pinnedAt":null,
            "messageEndSeq":4,"joinRequestEndFeedId":0,
            "joinRequestReadFeedId":0,"groupInviteEndFeedId":0,
            "lastReadSeq":0,"announcementReadFeedId":0,
            "unreadCount":2,"previews":[],"notificationPreviews":[]
        });
        let snapshot: super::super::attention::ThreadFeedSnapshot =
            serde_json::from_value(input.clone()).unwrap();
        insert(&conn, 1, &snapshot, 0).unwrap();
        super::super::thread_resource_sync::advance(&conn, 1, 7, 0, 0, "3").unwrap();
        assert_eq!(
            read(&conn, 1, 7).unwrap().unwrap()["meta"]["memberCount"],
            0
        );
        let mut meta = super::super::group_meta_store::GroupMetaState {
            member_count: 2,
            feed_id: "3".into(),
            announcement_feed_id: None,
            announcement_text: None,
            announcement_created_at: None,
            announcement_origin_created_at: None,
            recovery_through: None,
        };
        super::super::group_meta_store::commit(&conn, 1, 7, &meta).unwrap();
        let restored = read(&conn, 1, 7).unwrap().unwrap();
        assert_eq!(
            restored["profile"],
            serde_json::json!({"name":"!room","bio":"","avatarDigest":null})
        );
        assert_eq!(restored["account"], "!room");
        assert_eq!(restored["publisherNamespaceId"], 0);
        assert_eq!(restored["selfMentionNamespaceId"], 12);
        let mut missing = input.clone();
        missing
            .as_object_mut()
            .unwrap()
            .remove("selfMentionNamespaceId");
        assert!(
            serde_json::from_value::<super::super::attention::ThreadFeedSnapshot>(missing).is_err()
        );
        assert_eq!(restored["meta"]["memberCount"], 2);
        assert_eq!(restored["messageEndSeq"], 4);
        // List counts are exactly the server feed facts.
        assert_eq!(restored["unreadCount"], 2);
        assert_eq!(restored["lastReadSeq"], 0);
        for field in ["serverUnreadCount", "serverLastReadSeq", "localReadSeq", "tombstoneEndSeq"] {
            assert!(restored.get(field).is_none());
        }
        assert_eq!(restored.get("lastMessageSeq"), Some(&Value::Null));
        assert!(restored.get("mentionUnread").is_none());
        assert_eq!(restored["meta"]["announcementFeedId"], Value::Null);
        assert_eq!(restored["meta"]["recoveryAnnouncementFeedId"], Value::Null);
        assert_eq!(restored["profileRev"], 3);
        for obsolete in [
            "group",
            "peerUser",
            "authorityNamespaceId",
            "threadProfileRev",
        ] {
            assert!(restored.get(obsolete).is_none());
        }
        let mut columns = conn.prepare("PRAGMA table_info(threads)").unwrap();
        let names: Vec<String> = columns
            .query_map([], |row| row.get(1))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert!(!names.contains(&"payload_json".to_owned()));
        assert!(!names.contains(&"profile_rev".to_owned()));
        assert!(names.contains(&"thread_profile_rev".to_owned()));
        for derived in [
            "last_message_seq",
            "last_message_at",
            "last_message_preview",
            "last_message_sender_account",
            "last_message_sender_namespace_id",
        ] {
            assert!(!names.contains(&derived.to_owned()));
        }
        assert!(!names.contains(&"group_dissolved_at".to_owned()));
        assert!(restored["meta"].get("dissolvedAt").is_none());
        assert!(!names.contains(&"group_member_count".to_owned()));
        assert!(!names.contains(&"group_meta_feed_id".to_owned()));
        assert!(!names.contains(&"group_meta_recovery_through".to_owned()));
        assert!(!names.contains(&"group_owner_id".to_owned()));
        assert!(!names.contains(&"group_announcement_known".to_owned()));
        assert!(!names.contains(&"group_recovery_announcement_known".to_owned()));
        assert!(restored["meta"].get("ownerId").is_none());
        for obsolete in [
            "subject_created_at",
            "subject_updated_at",
            "peer_is_deleted",
        ] {
            assert!(!names.contains(&obsolete.to_owned()));
        }
        for obsolete in ["createdAt", "updatedAt", "isDeleted"] {
            assert!(restored["profile"].get(obsolete).is_none());
        }
        let mut peer = snapshot.clone();
        peer.thread_id = 8;
        peer.kind = "P2P".into();
        peer.subject_account = "peer".into();
        insert(&conn, 1, &peer, 0).unwrap();
        let peer = read(&conn, 1, 8).unwrap().unwrap();
        assert!(peer.get("meta").is_none());
        for obsolete in ["createdAt", "updatedAt", "isDeleted"] {
            assert!(peer["profile"].get(obsolete).is_none());
        }

        assert!(insert(&conn, 1, &snapshot, 0).is_err());
        let cleared = read(&conn, 1, 7).unwrap().unwrap();
        assert!(cleared["meta"]["announcementFeedId"].is_null());
        assert!(cleared["meta"]["recoveryAnnouncementFeedId"].is_null());
        meta.announcement_feed_id = Some("4".into());
        meta.announcement_created_at = Some(1_000);
        meta.announcement_origin_created_at = Some(500);
        meta.recovery_through = Some("5".into());
        super::super::group_meta_store::commit(&conn, 1, 7, &meta).unwrap();
        // Reinitialization is rejected rather than overwriting committed facts.
        assert!(insert(&conn, 1, &snapshot, 0).is_err());
        let restored = read(&conn, 1, 7).unwrap().unwrap();
        assert_eq!(restored["meta"]["memberCount"], 2);
        assert_eq!(restored["meta"]["groupMetaFeedId"], "3");
        assert_eq!(restored["meta"]["announcementFeedId"], "4");
        assert_eq!(restored["meta"]["announcementCreatedAt"], 1_000);
        assert_eq!(restored["meta"]["announcementOriginCreatedAt"], 500);
        assert_eq!(restored["meta"]["announcementText"], Value::Null);
        assert_eq!(restored["meta"]["recoveryThrough"], "5");
        assert!(restored["meta"].get("recoveryAnnouncementFeedId").is_none());
        meta.announcement_feed_id = None;
        meta.announcement_text = Some("Missing feed id".into());
        assert!(super::super::group_meta_store::commit(&conn, 1, 7, &meta).is_err());
    }
}
