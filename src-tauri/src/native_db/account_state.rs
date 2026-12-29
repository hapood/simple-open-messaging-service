use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize, Serializer};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AccountSelfProfile {
    id: i64,
    account: String,
    is_group: bool,
    namespace_id: i64,
    profile_rev: i64,
    is_deleted: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AccountSelfIdentity {
    account: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AccountComposerDraftQuote {
    pub(crate) seq: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AccountComposerDraft {
    pub(crate) thread_id: i64,
    pub(crate) text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) quote: Option<AccountComposerDraftQuote>,
    pub(crate) updated_at: i64,
}

/// Convert a wire coordinate to SQLite INTEGER without rounding or interpreting the ID.
pub(super) fn request_id_to_sqlite(value: &str) -> Result<i64, String> {
    let id = value.parse::<i64>().map_err(|_| "invalid request ID")?;
    if id < 0 || id.to_string() != value {
        return Err("invalid request ID".into());
    }
    Ok(id)
}

fn decimal<S: Serializer>(id: &Option<i64>, serializer: S) -> Result<S::Ok, S::Error> {
    id.map(|value| value.to_string()).serialize(serializer)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountState {
    schema_version: i64,
    self_profile: Option<AccountSelfProfile>,
    self_identity: Option<AccountSelfIdentity>,
    composer_drafts: Vec<AccountComposerDraft>,
    thread_feed_cursor: Option<i64>,
    state_feed_id: Option<i64>,
    state_feed_full_through: Option<i64>,
    state_feed_target: i64,
    profile_namespace_change_end_id: Option<i64>,
    #[serde(serialize_with = "decimal")]
    intent_request_end_id: Option<i64>,
    #[serde(serialize_with = "decimal")]
    intent_request_read_id: Option<i64>,
    #[serde(serialize_with = "decimal")]
    intent_request_optimistic_read_id: Option<i64>,
}

fn decode<T: serde::de::DeserializeOwned>(text: String) -> rusqlite::Result<T> {
    serde_json::from_str(&text).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
    })
}

pub(super) fn read(conn: &Connection) -> Result<AccountState, String> {
    conn.query_row(
        "SELECT schema_version,self_profile_json,self_identity_json,composer_drafts_json,
         thread_feed_cursor,state_feed_id,state_feed_full_through,profile_namespace_change_end_id,
         intent_request_end_id,intent_request_read_id,intent_request_optimistic_read_id,state_feed_target
         FROM account_state",
        [],
        |row| {
            Ok(AccountState {
                schema_version: row.get(0)?,
                self_profile: row.get::<_, Option<String>>(1)?.map(decode).transpose()?,
                self_identity: row.get::<_, Option<String>>(2)?.map(decode).transpose()?,
                composer_drafts: decode(row.get(3)?)?,
                thread_feed_cursor: row.get(4)?,
                state_feed_id: row.get(5)?,
                state_feed_full_through: row.get(6)?,
                state_feed_target: row.get(11)?,
                profile_namespace_change_end_id: row.get(7)?,
                intent_request_end_id: row.get(8)?,
                intent_request_read_id: row.get(9)?,
                intent_request_optimistic_read_id: row.get(10)?,
            })
        },
    )
    .optional()
    .map_err(|error| format!("read account state: {error}"))?
    .ok_or_else(|| "missing account state".into())
}

/// Prepare the single account row before publishing login admission. Existing account data is
/// retained, but a cache created by a different login session is never silently adopted or
/// overwritten: the session UUID recorded in cache_meta must match the installing session.
pub(crate) fn prepare_session_account(
    conn: &Connection,
    session: &crate::login_session_store::LoginSessionId,
    account: &crate::login_session_store::SessionAccount,
) -> Result<(), String> {
    account.validate()?;
    let stored: Option<String> = conn
        .query_row(
            "SELECT value_json FROM cache_meta WHERE key='ownerSession'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("validate session account storage: {e}"))?;
    match stored.as_deref() {
        Some(owner) if owner == session.to_string() => {}
        Some(_) => return Err("native session account storage mismatch".into()),
        None => {
            conn.execute(
                "INSERT INTO cache_meta(key,value_json) VALUES('ownerSession',?1)
                 ON CONFLICT(key) DO NOTHING",
                [session.to_string()],
            )
            .map_err(|e| format!("prepare session account storage: {e}"))?;
        }
    }
    conn.execute(
        "INSERT INTO account_state(singleton) VALUES(1) ON CONFLICT(singleton) DO NOTHING",
        [],
    )
    .map_err(|e| format!("prepare session account storage: {e}"))?;
    Ok(())
}

/** Explicit initialization is separate from strict reads; it creates no observed heads. */
#[tauri::command]
pub(crate) async fn native_db_initialize_account_state(
) -> Result<crate::login_session_store::LoginSessionId, String> {
    let work = super::capture_database_work()?;
    let id = work.owner().id().clone();
    super::spawn_owned_database(Ok(work), move |conn| {
        conn.execute(
            "INSERT INTO account_state(singleton) VALUES(1) ON CONFLICT(singleton) DO NOTHING",
            [],
        )
        .map_err(|error| format!("initialize account state: {error}"))?;
        Ok(id)
    })
    .await
    .map_err(|error| format!("join account initialization: {error}"))?
}

#[tauri::command]
pub(crate) async fn native_db_read_account_state() -> Result<AccountState, String> {
    super::spawn_login_database(move |conn| read(conn))
        .await
        .map_err(|error| format!("join account read: {error}"))?
}

#[tauri::command]
pub(crate) async fn native_db_write_self_profile(
    profile: AccountSelfProfile,
) -> Result<(), String> {
    super::spawn_login_database(move |conn| {
        // Identity comes from the session store (the login authority), never from the cache.
        let account = super::preferences_connection()?.with_database(|conn| {
            crate::login_session_store::SessionStore::read(conn)?
                .account
                .ok_or_else(|| "native session account is required".to_string())
        })?;
        if profile.id != account.user_id {
            return Err("profile account mismatch".into());
        }
        let identity = AccountSelfIdentity {
            account: profile.account.clone(),
        };
        let changed = conn.execute(
            "UPDATE account_state SET self_profile_json=?1,self_identity_json=?2",
            params![serde_json::to_string(&profile).map_err(|e| e.to_string())?,
                serde_json::to_string(&identity).map_err(|e| e.to_string())?],
        ).map_err(|error| format!("write self profile: {error}"))?;
        if changed != 1 {
            return Err("missing account state".into());
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("join profile write: {error}"))?
}

/** Persist only the local read intent. Network submission and retry belong to the runtime. */
#[tauri::command]
pub(crate) async fn native_db_advance_intent_request_read(
    observed_end_id: String,
) -> Result<AccountState, String> {
    let target = request_id_to_sqlite(&observed_end_id)?;
    let work = super::capture_database_work()?;
    super::spawn_owned_database(Ok(work.clone()), move |conn| {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|error| format!("begin request read intent: {error}"))?;
        let changed = tx
            .execute(
                "UPDATE account_state SET intent_request_optimistic_read_id=CASE
             WHEN ?1 <= COALESCE(intent_request_read_id,0) THEN intent_request_optimistic_read_id
             ELSE MAX(COALESCE(intent_request_optimistic_read_id,0),?1) END",
                params![target],
            )
            .map_err(|error| format!("persist request read intent: {error}"))?;
        if changed != 1 {
            return Err("missing account state".into());
        }
        let state = read(&tx)?;
        tx.commit()
            .map_err(|error| format!("commit request read intent: {error}"))?;
        super::notifications::refresh_requests(work);
        Ok(state)
    })
    .await
    .map_err(|error| format!("join request read intent: {error}"))?
}

pub(crate) fn read_composer_drafts(conn: &Connection) -> Result<Vec<AccountComposerDraft>, String> {
    Ok(read(conn)?.composer_drafts)
}

pub(crate) fn upsert_or_remove_composer_draft(
    conn: &mut Connection,
    thread_id: i64,
    draft: Option<AccountComposerDraft>,
) -> Result<bool, String> {
    if thread_id <= 0 {
        return Err("invalid composer draft thread".into());
    }
    if let Some(ref d) = draft {
        if d.thread_id != thread_id
            || d.updated_at < 0
            || d.quote.as_ref().is_some_and(|q| q.seq <= 0)
        {
            return Err("invalid composer draft".into());
        }
    }
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format!("begin composer draft update: {e}"))?;
    let mut drafts = read(&tx)?.composer_drafts;
    let before = drafts.clone();
    drafts.retain(|item| item.thread_id != thread_id);
    if let Some(d) = draft {
        let display = crate::composer_codec::composer_canonical_to_display_text(&d.text);
        if !display.trim().is_empty() || d.quote.is_some() {
            drafts.push(d);
        }
    }
    if drafts == before {
        return Ok(false);
    }
    let changed = tx
        .execute(
            "UPDATE account_state SET composer_drafts_json=?1",
            params![serde_json::to_string(&drafts).map_err(|e| e.to_string())?],
        )
        .map_err(|e| format!("write composer drafts: {e}"))?;
    if changed != 1 {
        return Err("missing account state".into());
    }
    tx.commit()
        .map_err(|e| format!("commit composer draft update: {e}"))?;
    Ok(true)
}

#[tauri::command]
pub(crate) async fn native_db_write_composer_drafts(
    drafts: Vec<AccountComposerDraft>,
) -> Result<(), String> {
    super::spawn_login_database(move |conn| {
        if drafts.iter().any(|draft| {
            draft.thread_id <= 0
                || draft.updated_at < 0
                || draft.quote.as_ref().is_some_and(|q| q.seq <= 0)
        }) {
            return Err("invalid composer draft".into());
        }
        let changed = conn
            .execute(
                "UPDATE account_state SET composer_drafts_json=?1",
                params![
                    serde_json::to_string(&drafts).map_err(|e| e.to_string())?
                ],
            )
            .map_err(|error| format!("write composer drafts: {error}"))?;
        if changed != 1 {
            return Err("missing account state".into());
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("join draft write: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cache() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        super::super::create_cache_schema(&conn).unwrap();
        conn
    }

    #[test]
    fn admission_prepares_account_without_display_and_preserves_existing_data() {
        let conn = cache();
        let account = crate::login_session_store::SessionAccount::fixture();
        let session = crate::login_session_store::LoginSessionId::new();
        prepare_session_account(&conn, &session, &account).unwrap();
        let state = read(&conn).unwrap();
        assert!(state.self_profile.is_none());
        assert!(state.self_identity.is_none());
        conn.execute(
            "UPDATE account_state SET state_feed_id=17 WHERE singleton=1",
            [],
        )
        .unwrap();
        prepare_session_account(&conn, &session, &account).unwrap();
        assert_eq!(read(&conn).unwrap().state_feed_id, Some(17));
        let other_session = crate::login_session_store::LoginSessionId::new();
        assert!(prepare_session_account(&conn, &other_session, &account).is_err());
        assert_eq!(read(&conn).unwrap().state_feed_id, Some(17));
    }

    #[test]
    fn self_account_state_contains_only_account_facts() {
        let facts = serde_json::json!({
            "id": 1, "account": "alice", "namespaceId": 0,
            "profileRev": 7, "isGroup": false, "isDeleted": false,
        });
        let account: AccountSelfProfile = serde_json::from_value(facts.clone()).unwrap();
        assert_eq!(serde_json::to_value(account).unwrap(), facts);
    }

    #[test]
    fn self_account_state_rejects_display_copies() {
        for field in ["name", "avatar", "bio"] {
            let mut facts = serde_json::json!({
                "id": 1, "account": "alice", "namespaceId": 0,
                "profileRev": 7, "isGroup": false, "isDeleted": false,
            });
            facts[field] = "obsolete".into();
            assert!(serde_json::from_value::<AccountSelfProfile>(facts).is_err());
        }
    }
}
