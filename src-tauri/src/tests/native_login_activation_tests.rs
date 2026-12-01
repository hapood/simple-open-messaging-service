use super::*;
use crate::auth_lifecycle::{AuthLifecycle, Phase, TransitionGuard};
use crate::login_session_store::{LifecycleState, LoginSessionId, SessionAccount, SessionStore};
use std::sync::Arc;

fn prepare() -> (
    TransitionGuard,
    LoginSessionId,
    Arc<crate::login_connection::LoginConnection>,
) {
    shared_test_location();
    assert!(current_login().unwrap().is_none());
    preferences_connection()
        .unwrap()
        .with_database(|conn| {
            conn.execute_batch("DELETE FROM app_state;")
                .map_err(|e| e.to_string())?;
            app_state::put(
                conn,
                app_state::SCHEMA_VERSION_KEY,
                &app_state::SCHEMA_VERSION.to_string(),
            )?;
            SessionStore::initialize(conn, true)
        })
        .unwrap();
    let lifecycle = Arc::new(AuthLifecycle::default());
    let guard = lifecycle.enter(Phase::Login).unwrap();
    let id = LoginSessionId::try_from(
        prepare_fresh_login(preferences_connection().unwrap(), &guard).unwrap(),
    )
    .unwrap();
    guard.register_login(&id.to_string()).unwrap();
    let owner = login_connection(&id).unwrap();
    (guard, id, owner)
}

fn journal_sql(sql: &str) {
    preferences_connection()
        .unwrap()
        .with_database(|conn| conn.execute_batch(sql).map_err(|e| e.to_string()))
        .unwrap();
}

fn fail_journal() {
    // Fail after lifecycle and UUID writes, so the journal must roll back its own transaction.
    journal_sql(
        "CREATE TEMP TRIGGER fail_login_account BEFORE INSERT ON main.app_state
        WHEN NEW.key='sessionAccount' BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END;",
    );
}

fn account_rows(owner: &crate::login_connection::LoginConnection) -> Vec<i64> {
    owner
        .with_initialization_database(|conn| {
            conn.prepare("SELECT user_id FROM account_state ORDER BY user_id")
                .and_then(|mut stmt| stmt.query_map([], |row| row.get(0))?.collect())
                .map_err(|e| e.to_string())
        })
        .unwrap()
}

#[test]
fn journal_failure_leaves_preparation_reusable_for_a_different_account() {
    let _filesystem = FILESYSTEM_TEST_LOCK.lock().unwrap();
    let (guard, id, owner) = prepare();
    let alice = SessionAccount::fixture();
    let bob = SessionAccount {
        user_id: 2,
        account: "bob".into(),
        namespace_id: 0,
    };
    fail_journal();
    let error = activate_login_account(&id, &alice, "alice-token", &guard).unwrap_err();
    assert!(error.contains("journal unavailable"), "{error}");
    assert!(owner.credential().is_err());
    assert!(!owner.cancellation().is_cancelled());
    assert!(account_rows(&owner).is_empty());
    preferences_connection()
        .unwrap()
        .with_database(|conn| {
            let record = SessionStore::read(conn)?;
            assert_eq!(record.state, LifecycleState::SignedOut);
            assert!(record.session.is_none());
            assert!(record.account.is_none());
            Ok(())
        })
        .unwrap();
    journal_sql("DROP TRIGGER fail_login_account;");
    assert_eq!(
        prepare_fresh_login(preferences_connection().unwrap(), &guard).unwrap(),
        id.to_string()
    );
    assert!(Arc::ptr_eq(&owner, &login_connection(&id).unwrap()));
    activate_login_account(&id, &bob, "bob-token", &guard).unwrap();
    assert_eq!(owner.credential().unwrap(), "bob-token");
    assert_eq!(account_rows(&owner), vec![bob.user_id]);
    end_login_durable(&id).unwrap();
}

#[test]
fn journal_failure_on_active_owner_preserves_credential_and_cached_data() {
    let _filesystem = FILESYSTEM_TEST_LOCK.lock().unwrap();
    let (guard, id, owner) = prepare();
    let account = SessionAccount::fixture();
    activate_login_account(&id, &account, "token", &guard).unwrap();
    owner
        .with_database(|conn| {
            conn.execute("UPDATE account_state SET state_feed_id=17", [])
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
        .unwrap();
    let work = owner.capture_database_work().unwrap();
    fail_journal();
    assert!(activate_login_account(&id, &account, "token", &guard)
        .unwrap_err()
        .contains("journal unavailable"));
    journal_sql("DROP TRIGGER fail_login_account;");
    assert_eq!(owner.credential().unwrap(), "token");
    work.assert_current().unwrap();
    owner
        .with_database(|conn| {
            assert_eq!(
                conn.query_row("SELECT state_feed_id FROM account_state", [], |row| row
                    .get::<_, i64>(0))
                    .unwrap(),
                17
            );
            Ok(())
        })
        .unwrap();
    end_login_durable(&id).unwrap();
}

#[test]
fn cache_commit_failure_after_journal_activation_keeps_durable_identity_for_retry() {
    let _filesystem = FILESYSTEM_TEST_LOCK.lock().unwrap();
    let (guard, id, owner) = prepare();
    let account = SessionAccount::fixture();
    // The insert succeeds but COMMIT fails, after the separate journal has committed.
    owner
        .with_initialization_database(|conn| {
            conn.execute_batch(
                "CREATE TABLE activation_parent(id INTEGER PRIMARY KEY);
            CREATE TABLE activation_child(id INTEGER REFERENCES activation_parent(id)
                DEFERRABLE INITIALLY DEFERRED);
            CREATE TEMP TRIGGER fail_cache_commit AFTER INSERT ON main.account_state
            BEGIN INSERT INTO activation_child VALUES(1); END;",
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
    let error = activate_login_account(&id, &account, "token", &guard).unwrap_err();
    assert!(
        error.contains("commit login account preparation"),
        "{error}"
    );
    assert!(account_rows(&owner).is_empty());
    assert!(owner.credential().is_err());
    assert!(!owner.cancellation().is_cancelled());
    assert!(Arc::ptr_eq(&owner, &login_connection(&id).unwrap()));
    preferences_connection()
        .unwrap()
        .with_database(|conn| {
            let record = SessionStore::read(conn)?;
            assert_eq!(record.active_session(), Some(&id));
            assert_eq!(record.account, Some(account.clone()));
            Ok(())
        })
        .unwrap();
    let other = SessionAccount {
        user_id: 2,
        account: "bob".into(),
        namespace_id: 0,
    };
    assert_eq!(
        activate_login_account(&id, &other, "other", &guard).unwrap_err(),
        "native session account mismatch"
    );
    owner
        .with_initialization_database(|conn| {
            conn.execute_batch("DROP TRIGGER fail_cache_commit;")
                .map_err(|e| e.to_string())
        })
        .unwrap();
    activate_login_account(&id, &account, "token", &guard).unwrap();
    assert_eq!(owner.credential().unwrap(), "token");
    assert_eq!(account_rows(&owner), vec![account.user_id]);
    end_login_durable(&id).unwrap();
}

#[test]
fn ended_owner_after_journal_activation_cannot_publish_or_damage_successor() {
    let _filesystem = FILESYSTEM_TEST_LOCK.lock().unwrap();
    let (guard, id, owner) = prepare();
    let account = SessionAccount::fixture();
    // End admission at the last journal write. SQL may drain, but its result must not
    // publish a credential or run destructive compensation for the committed journal.
    preferences_connection()
        .unwrap()
        .with_database(|conn| {
            let ending = owner.clone();
            conn.create_scalar_function(
                "end_activating_owner",
                0,
                rusqlite::functions::FunctionFlags::SQLITE_UTF8,
                move |_| {
                    ending.end().unwrap();
                    Ok(0)
                },
            )
            .map_err(|e| e.to_string())?;
            conn.execute_batch(
                "CREATE TEMP TRIGGER end_login_activation AFTER INSERT ON main.app_state
            WHEN NEW.key='sessionAccount' BEGIN SELECT end_activating_owner(); END;",
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
    assert_eq!(
        activate_login_account(&id, &account, "old", &guard).unwrap_err(),
        "native login superseded"
    );
    journal_sql("DROP TRIGGER end_login_activation;");
    preferences_connection()
        .unwrap()
        .with_database(|conn| {
            conn.remove_function("end_activating_owner", 0)
                .map_err(|e| e.to_string())?;
            assert_eq!(SessionStore::read(conn)?.active_session(), Some(&id));
            Ok(())
        })
        .unwrap();
    assert!(Arc::ptr_eq(&owner, &login_connection(&id).unwrap()));
    assert!(owner.credential().is_err());
    let next = LoginSessionId::try_from(
        prepare_fresh_login(preferences_connection().unwrap(), &guard).unwrap(),
    )
    .unwrap();
    guard.register_login(&next.to_string()).unwrap();
    let successor = login_connection(&next).unwrap();
    activate_login_account(&next, &account, "successor", &guard).unwrap();
    assert_eq!(
        activate_login_account(&id, &account, "late", &guard).unwrap_err(),
        "native login superseded"
    );
    assert_eq!(successor.credential().unwrap(), "successor");
    assert_eq!(account_rows(&successor), vec![account.user_id]);
    end_login_durable(&next).unwrap();
}
