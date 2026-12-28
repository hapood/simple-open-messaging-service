use super::*;
use serde_json::json;

fn owner() -> std::sync::Arc<crate::login_connection::LoginConnection> {
    let conn = Connection::open_in_memory().unwrap();
    crate::native_db::create_cache_schema(&conn).unwrap();
    crate::native_db::thread_store::insert_test_thread(&conn, 42, 0);
    let owner = crate::login_connection::LoginConnection::preparing(
        crate::login_session_store::LoginSessionId::try_from(uuid::Uuid::new_v4().to_string())
            .unwrap(),
        conn,
    );
    owner
        .begin_activation()
        .unwrap()
        .commit("token".into())
        .unwrap();
    owner
}

fn body(seq: i64) -> Value {
    json!({"threadId":42,"seq":seq,"createdAt":100,"updatedAt":101,
        "creator":{"account":"alice","namespaceId":0},"profileRev":3,
        "contentType":"TEXT","content":"private body","isDeleted":false})
}

async fn page(
    owner: &std::sync::Arc<crate::login_connection::LoginConnection>,
    messages: Vec<Value>,
) -> Result<CommittedMessagePage, String> {
    commit_native_message_page(
        owner.capture_database_work().unwrap(),
        42,
        Some(MessageInterval { left: 0, right: 10 }),
        messages,
        vec![],
        None,
    )
    .await
}

async fn delete(owner: &std::sync::Arc<crate::login_connection::LoginConnection>) {
    apply_deleted_messages(
        owner.capture_database_work().unwrap(),
        42,
        vec![json!({"threadId":42,"messageSeq":4,"deletionSeq":1,"type":"USER_RETRACTION"})],
        1,
    )
    .await
    .unwrap();
}

fn deleted_body(seq: i64) -> Value {
    message_tomb(42, seq, "USER_RETRACTION").unwrap()
}

fn raw(conn: &Connection, seq: i64) -> Value {
    parse_json(
        conn.query_row(
            "SELECT payload_json FROM messages WHERE thread_id=42 AND seq=?1",
            [seq],
            |r| r.get(0),
        )
        .unwrap(),
    )
    .unwrap()
}

#[tokio::test]
async fn cutoff_uses_actual_rows_not_target_or_absent_facts() {
    let owner = owner();
    delete(&owner).await;
    owner
        .with_database(|conn| {
            assert_eq!(read_tombstone_cutoff(conn, 42)?, 4);
            let tx = conn.transaction().unwrap();
            crate::native_db::thread_resource_sync::advance(&tx, 42, 100, 0, "0")?;
            put_cached_messages(&tx, vec![body(4), body(20)], None)?;
            tx.commit().unwrap();
            // The target is 100, but only rows through 20 are stored.
            assert_eq!(read_tombstone_cutoff(conn, 42)?, 20);
            let tx = conn.transaction().unwrap();
            store_message_deletion(&tx, 42, 20, "USER_RETRACTION")?;
            tx.commit().unwrap();
            assert_eq!(read_tombstone_cutoff(conn, 42)?, 20);
            assert_eq!(raw(conn, 20), deleted_body(20));
            Ok(())
        })
        .unwrap();
    reset_thread_message_cache(&owner, 42).unwrap();
    owner
        .with_database(|conn| {
            assert_eq!(read_tombstone_cutoff(conn, 42)?, 0);
            Ok(())
        })
        .unwrap();
}

#[test]
fn cached_write_returns_persisted_live_slots_without_extending_ranges() {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::native_db::create_cache_schema(&conn).unwrap();
    let tx = conn.transaction().unwrap();
    store_message_deletion(&tx, 42, 4, "USER_RETRACTION").unwrap();
    put_cached_messages(&tx, vec![body(6)], None).unwrap();
    let mut replacement = body(6);
    replacement["content"] = json!("replacement");
    let mut other = body(4);
    other["threadId"] = json!(99);
    let rows = put_cached_messages(&tx, vec![other.clone(), body(4), replacement], None).unwrap();
    tx.commit().unwrap();
    assert_eq!(rows.messages, vec![other, body(6)]);
    assert_eq!(rows.target, None);
    assert!(load_message_ranges(&conn, 42).unwrap().is_empty());
    assert!(load_message_ranges(&conn, 99).unwrap().is_empty());
}

fn evidence(kind: &str, target: &Value) -> Option<quote::QuoteEvidence> {
    Some(serde_json::from_value(json!({
        "threadId":42, "outcome":{"kind":kind,"target":target}
    })).unwrap())
}

fn quote_at(conn: &Connection, target: &Value) -> Option<Value> {
    let anchor = serde_json::from_value(target.clone()).unwrap();
    quote::read_quote_target(conn, 42, &anchor).unwrap()
}

fn remote_body() -> Value {
    let mut message = body(4);
    message["publisherNamespaceId"] = json!(3);
    message["originSeq"] = json!(81);
    message
}

#[tokio::test]
async fn quote_evidence_only_write_and_live_reconciliation() {
    for history in [true, false] {
        let owner = owner();
        let local = json!({"kind":"local","seq":4});
        let remote = json!({"kind":"origin","namespaceId":3,"originSeq":81});
        owner.with_database(|conn| {
            let tx = conn.transaction().unwrap();
            assert_eq!(quote_at(&tx, &remote), None);
            let commit = put_cached_messages(&tx, vec![], evidence("syncing", &remote))?;
            assert!(commit.messages.is_empty());
            assert_eq!(commit.target, Some(json!({"kind":"syncing","target":remote})));
            put_cached_messages(&tx, vec![], evidence("missing", &local))?;
            tx.commit().unwrap();
            assert_eq!(quote_at(conn, &remote), Some(json!({"kind":"syncing","target":remote})));
            assert_eq!(quote_at(conn, &local), Some(json!({"kind":"missing","target":local})));
            assert!(load_message_ranges(conn, 42)?.is_empty());
            if !history {
                let tx = conn.transaction().unwrap();
                put_cached_messages(&tx, vec![remote_body()], None)?;
                tx.commit().unwrap();
            }
            Ok(())
        }).unwrap();
        if history {
            page(&owner, vec![remote_body()]).await.unwrap();
        }
        owner.with_database(|conn| {
            let zero = json!({"kind":"origin","namespaceId":0,"originSeq":4});
            for key in [&local, &remote, &zero] {
                assert_eq!(quote_at(conn, key), Some(json!({"kind":"message","message":remote_body()})));
            }
            let count: i64 = conn.query_row("SELECT count(*) FROM quote_evidence", [], |r| r.get(0)).unwrap();
            assert_eq!(count, 0);
            Ok(())
        }).unwrap();
    }
}

#[tokio::test]
async fn quote_tomb_alias_survives_either_arrival_order_until_thread_reset() {
    for deletion_first in [true, false] {
        let owner = owner();
        let remote = json!({"kind":"origin","namespaceId":3,"originSeq":81});
        if deletion_first { delete(&owner).await; }
        owner.with_database(|conn| {
            let tx = conn.transaction().unwrap();
            let rows = put_cached_messages(&tx, vec![remote_body()], evidence("syncing", &remote))?;
            assert_eq!(rows.messages.is_empty(), deletion_first);
            assert_eq!(rows.target.unwrap()["kind"], if deletion_first { "missing" } else { "message" });
            tx.commit().unwrap();
            Ok(())
        }).unwrap();
        if !deletion_first { delete(&owner).await; }
        owner.with_database(|conn| {
            let tx = conn.transaction().unwrap();
            put_cached_messages(&tx, vec![], evidence("syncing", &remote))?;
            tx.commit().unwrap();
            for key in [&remote, &json!({"kind":"local","seq":4})] {
                assert_eq!(quote_at(conn, key), Some(json!({"kind":"missing","target":key})));
            }
            assert_eq!(raw(conn, 4), deleted_body(4));
            Ok(())
        }).unwrap();
        reset_thread_message_cache(&owner, 42).unwrap();
        owner.with_database(|conn| {
            assert_eq!(quote_at(conn, &remote), None);
            Ok(())
        }).unwrap();
    }
}

#[test]
fn quote_missing_hides_stale_body_until_new_authoritative_write() {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::native_db::create_cache_schema(&conn).unwrap();
    let target = json!({"kind":"origin","namespaceId":3,"originSeq":81});
    let tx = conn.transaction().unwrap();
    put_cached_messages(&tx, vec![remote_body()], None).unwrap();
    for kind in ["missing", "syncing"] {
        let commit = put_cached_messages(&tx, vec![], evidence(kind, &target)).unwrap();
        assert_eq!(commit.target, Some(json!({"kind":"missing","target":target})));
        assert_eq!(quote_at(&tx, &target), commit.target);
    }
    assert_eq!(raw(&tx, 4), remote_body());
    let commit = put_cached_messages(&tx, vec![remote_body()], evidence("syncing", &target)).unwrap();
    assert_eq!(commit.target, Some(json!({"kind":"message","message":remote_body()})));
}

#[test]
fn quote_write_rolls_back_with_invalid_body() {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::native_db::create_cache_schema(&conn).unwrap();
    let target = json!({"kind":"local","seq":7});
    let tx = conn.transaction().unwrap();
    assert!(put_cached_messages(&tx, vec![body(0)], evidence("missing", &target)).is_err());
    drop(tx);
    assert_eq!(quote_at(&conn, &target), None);
}

#[test]
fn tomb_stub_prevents_live_body_insertion() {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::native_db::create_cache_schema(&conn).unwrap();
    conn.execute(
        "INSERT INTO messages VALUES(42,4,0,?1)",
        [message_tomb(42, 4, "USER_RETRACTION").unwrap().to_string()],
    )
    .unwrap();
    assert_eq!(read_tombstone_cutoff(&conn, 42).unwrap(), 4);
    assert_eq!(raw(&conn, 4), deleted_body(4));
    let tx = conn.transaction().unwrap();
    assert!(put_cached_messages(&tx, vec![body(4)], None).unwrap().messages.is_empty());
    tx.commit().unwrap();
    assert_eq!(raw(&conn, 4), deleted_body(4));
}

#[tokio::test]
async fn arrival_orders_never_hydrate_and_deletions_are_not_timeline_messages() {
    for deletion_first in [false, true] {
        let owner = owner();
        if deletion_first {
            delete(&owner).await;
        }
        let result = page(&owner, vec![body(4)]).await.unwrap();
        assert_eq!(result.messages.len(), usize::from(!deletion_first));
        if !deletion_first {
            delete(&owner).await;
        }
        assert!(page(&owner, vec![body(4)])
            .await
            .unwrap()
            .messages
            .is_empty());
        delete(&owner).await;
        owner
            .with_database(|conn| {
                let expected = deleted_body(4);
                assert_eq!(raw(conn, 4), expected);
                assert_eq!(
                    quote::read_quote_target(conn, 42, &quote::HistoryAnchor::Local { seq: 4 })?,
                    Some(json!({
                        "kind": "missing",
                        "target": quote::HistoryAnchor::Local { seq: 4 },
                    })),
                );
                assert_eq!(
                    count_unread_message_slots(
                        conn,
                        42,
                        0,
                        10,
                        &MessageCountOwner {
                            account: "me".into(),
                            namespace_id: 0
                        }
                    )?,
                    0
                );
                Ok(())
            })
            .unwrap();
        let work = owner.capture_database_work().unwrap();
        assert!(
            query_cached_messages(work.clone(), 42, Some(11), "desc".into(), 10)
                .await
                .unwrap()
                .is_empty()
        );
        assert!(
            query_cached_messages(work, 42, Some(0), "asc".into(), 10)
                .await
                .unwrap()
                .is_empty()
        );
        reset_thread_message_cache(&owner, 42).unwrap();
        owner
            .with_database(|conn| {
                assert!(load_message_ranges(conn, 42)?.is_empty());
                assert_eq!(read_deleted_hwm(conn, 42)?, Some(1));
                assert!(conn
                    .query_row("SELECT seq FROM messages WHERE seq=4", [], |r| r
                        .get::<_, i64>(0))
                    .optional()
                    .unwrap()
                    .is_none());
                Ok(())
            })
            .unwrap();
        assert_eq!(page(&owner, vec![body(4)])
            .await
            .unwrap()
            .messages
            .len(), 1);
    }
}

#[tokio::test]
async fn current_coverage_protects_existing_rows_and_absences_and_raw_page_is_validated() {
    let owner = owner();
    page(&owner, vec![body(4)]).await.unwrap();
    let mut replacement = body(4);
    replacement["content"] = json!("late changed content");
    let result = page(&owner, vec![replacement.clone(), body(5)])
        .await
        .unwrap();
    assert_eq!(result.messages, vec![body(4)]);
    assert!(page(&owner, vec![body(4), body(4)])
        .await
        .unwrap_err()
        .contains("duplicate"));
    assert!(commit_native_message_page(
        owner.capture_database_work().unwrap(),
        42,
        Some(MessageInterval { left: 0, right: 10 }),
        vec![body(4)],
        vec![ServerMessageRange {
            left: 3,
            right: 4,
            state: MessageRangeState::ServerPending
        }],
        None,
    )
    .await
    .unwrap_err()
    .contains("overlaps a server gap"));
    replacement["isDeleted"] = json!(true);
    assert!(page(&owner, vec![replacement])
        .await
        .unwrap_err()
        .contains("live bodies only"));
    owner
        .with_database(|conn| {
            assert_eq!(raw(conn, 4), body(4));
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                1
            );
            Ok(())
        })
        .unwrap();
}

#[tokio::test]
async fn page_persists_bodies_and_coverage_in_the_same_single_owner_cache() {
    let owner = owner();
    page(&owner, vec![body(4), body(6)]).await.unwrap();
    owner.with_database(|conn| {
        assert_eq!(raw(conn, 4), body(4));
        assert_eq!(raw(conn, 6), body(6));
        let covered: i64 = conn.query_row(
            "SELECT COUNT(*) FROM message_ranges WHERE thread_id=42
             AND left_exclusive=0 AND right_inclusive=10 AND state='LOCAL_COVERED'",
            [], |row| row.get(0),
        ).map_err(|e| e.to_string())?;
        assert_eq!(covered, 1);
        Ok(())
    }).unwrap();
}

#[tokio::test]
async fn page_returns_only_stored_live_values_for_response_coordinates() {
    let owner = owner();
    page(&owner, vec![body(4), body(6)]).await.unwrap();
    let mut replacement = body(6);
    replacement["content"] = json!("late changed content");
    assert_eq!(
        page(&owner, vec![replacement, body(5)])
            .await
            .unwrap()
            .messages,
        vec![body(6)]
    );
    assert_eq!(
        page(&owner, vec![body(6), body(4)]).await.unwrap().messages,
        vec![body(6), body(4)]
    );
    assert!(page(&owner, vec![]).await.unwrap().messages.is_empty());
}

#[tokio::test]
async fn cached_batches_filter_current_coverage_and_tombs_but_allow_both_server_gaps() {
    let owner = owner();
    delete(&owner).await;
    owner
        .with_database(|conn| {
            conn.execute_batch(
                "INSERT INTO message_ranges VALUES(42,0,2,'LOCAL_COVERED');
            INSERT INTO message_ranges VALUES(42,2,3,'SERVER_PENDING');
            INSERT INTO message_ranges VALUES(42,4,5,'SERVER_UNAVAILABLE');",
            )
            .unwrap();
            let tx = conn.transaction().unwrap();
            put_cached_messages(&tx, (1..=6).map(body).collect(), None)?;
            tx.commit().unwrap();
            assert_eq!(raw(conn, 4), deleted_body(4));
            let visible = load_live_messages_by_seqs(conn, 42, &[1, 2, 3, 4, 5, 6])?;
            assert_eq!(visible, vec![body(3), body(5), body(6)]);
            Ok(())
        })
        .unwrap();
}

#[tokio::test]
async fn wire_tombs_are_rejected_in_message_pages() {
    let owner = owner();
    page(&owner, vec![body(4)]).await.unwrap();
    assert!(page(
        &owner,
        vec![message_tomb(42, 4, "USER_RETRACTION").unwrap()]
    )
    .await
    .unwrap_err()
    .contains("live bodies only"));
}

#[tokio::test]
async fn query_tombs_are_rejected_in_message_pages() {
    let owner = owner();
    let mut tomb = body(4);
    tomb["contentType"] = json!("TOMB");
    tomb["isDeleted"] = json!(true);
    tomb["deletionType"] = json!("MODERATION_REMOVAL");
    assert!(page(&owner, vec![tomb])
        .await
        .unwrap_err()
        .contains("live bodies only"));
}

#[tokio::test]
async fn invalid_deletion_batch_and_failed_page_roll_back_all_writes() {
    let owner = owner();
    let error = apply_deleted_messages(
        owner.capture_database_work().unwrap(),
        42,
        vec![
            json!({"threadId":42,"messageSeq":4,"deletionSeq":1,"type":"USER_RETRACTION"}),
            json!({"threadId":42,"messageSeq":5,"deletionSeq":2,"type":"INVALID"}),
        ],
        2,
    )
    .await
    .unwrap_err();
    assert!(error.contains("deletion type"));
    owner.with_database(|conn| {
        assert_eq!(read_deleted_hwm(conn, 42)?, Some(0));
        assert_eq!(read_tombstone_cutoff(conn, 42)?, 0);
        conn.execute_batch("CREATE TEMP TRIGGER fail_range BEFORE INSERT ON message_ranges BEGIN SELECT RAISE(ABORT, 'fail range'); END;").unwrap();
        Ok(())
    }).unwrap();
    assert!(page(&owner, vec![body(4)])
        .await
        .unwrap_err()
        .contains("fail range"));
    owner
        .with_database(|conn| {
            assert!(load_live_messages_by_seqs(conn, 42, &[4])?.is_empty());
            assert!(load_message_ranges(conn, 42)?.is_empty());
            Ok(())
        })
        .unwrap();
}

#[tokio::test]
async fn parallel_body_and_deletion_commits_use_the_same_physical_exclusion() {
    let owner = owner();
    let (body_result, ()) = tokio::join!(page(&owner, vec![body(4)]), delete(&owner));
    body_result.unwrap();
    owner
        .with_database(|conn| {
            assert_eq!(raw(conn, 4), deleted_body(4));
            assert_eq!(read_deleted_hwm(conn, 42)?, Some(1));
            assert_eq!(
                load_message_ranges(conn, 42)?[0].state,
                MessageRangeState::LocalCovered
            );
            Ok(())
        })
        .unwrap();
}

#[tokio::test]
async fn covered_system_profile_correction_survives_refill_without_merge() {
    let owner = owner();
    let mut system = body(4);
    system["contentType"] = json!("SYSTEM");
    page(&owner, vec![system.clone()]).await.unwrap();
    owner
        .with_database(|conn| {
            assert!(correct_system_message_profile(
                conn, 42, 4, "alice", 7, 0, 2
            )?);
            Ok(())
        })
        .unwrap();
    let result = page(&owner, vec![system]).await.unwrap();
    assert_eq!(
        result.messages[0]["localSystemProfileRevs"]["[7,0,\"alice\"]"],
        2
    );
}

#[tokio::test]
async fn unread_counts_only_non_self_non_deleted_messages_without_a_page_limit() {
    let owner = owner();
    owner
        .with_database(|conn| {
            let tx = conn.transaction().unwrap();
            let mut messages: Vec<_> = (1..=120).map(body).collect();
            messages[0]["creator"] = json!({"account":"me","namespaceId":0});
            messages[1]["creator"] = json!({"account":"me","namespaceId":2});
            messages[2]["creator"] = Value::Null;
            put_cached_messages(&tx, messages, None)?;
            store_message_deletion(&tx, 42, 4, "USER_RETRACTION")?;
            tx.commit().unwrap();
            let owner = MessageCountOwner {
                account: "me".into(),
                namespace_id: 0,
            };
            assert_eq!(
                count_unread_message_slots(conn, 42, 0, 120, &owner)?,
                118
            );
            assert_eq!(count_unread_message_slots(conn, 42, 1, 4, &owner)?, 2);
            assert_eq!(count_unread_message_slots(conn, 42, 4, 4, &owner)?, 0);
            assert_eq!(count_unread_message_slots(conn, 42, 0, 120, &owner)?, 0);
            assert_eq!(count_unread_message_slots(conn, 99, 0, 120, &owner)?, 0);
            assert!(count_unread_message_slots(conn, 42, 5, 4, &owner).is_err());
            Ok(())
        })
        .unwrap();
}
