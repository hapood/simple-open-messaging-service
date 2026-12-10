use super::*;
use crate::login_connection::LoginConnection;
use crate::login_session_store::LoginSessionId;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

fn owner() -> Arc<LoginConnection> {
    let database = Connection::open_in_memory().unwrap();
    crate::native_db::create_cache_schema(&database).unwrap();
    crate::native_db::thread_store::insert_test_thread(&database, 42, 7, 3);
    database
        .execute_batch(
            "CREATE TEMP TABLE message_writes(seq INTEGER);
         CREATE TEMP TRIGGER message_connection_proof AFTER INSERT ON main.messages
         BEGIN INSERT INTO message_writes VALUES(NEW.seq); END;",
        )
        .unwrap();
    let id = LoginSessionId::try_from(uuid::Uuid::new_v4().to_string()).unwrap();
    let owner = LoginConnection::preparing(id, database);
    owner
        .begin_activation()
        .unwrap()
        .commit("history-token".into())
        .unwrap();
    owner
}

fn origins(proxy: &ServerSessionState, origin: &str) {
    proxy.routes.replace(origin.into(), None);
}

fn intent(owner: &Arc<LoginConnection>, proxy: &ServerSessionState) -> NativeHistoryIntent {
    let work = owner.capture_database_work().unwrap();
    NativeHistoryIntent {
        request: LoginRequest::capture(proxy, owner.clone()).unwrap(),
        events: crate::realtime::NativeEvents::for_database_work(None, work.clone()),
        work,
        user_id: 42,
        thread_id: 7,
    }
}

async fn read_query(socket: &mut TcpStream) -> Value {
    let mut bytes = Vec::new();
    let boundary = loop {
        if let Some(index) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
            break index + 4;
        }
        let mut buffer = [0; 1024];
        let size = socket.read(&mut buffer).await.unwrap();
        assert_ne!(size, 0);
        bytes.extend_from_slice(&buffer[..size]);
        assert!(bytes.len() < 32768);
    };
    let headers = String::from_utf8(bytes[..boundary].to_vec())
        .unwrap()
        .to_lowercase();
    assert!(headers.starts_with("post /api/v1/query-messages http/1.1\r\n"));
    assert!(headers.contains("authorization: bearer history-token\r\n"));
    assert!(headers.contains("content-type: application/json\r\n"));
    let length: usize = headers
        .lines()
        .find_map(|line| line.strip_prefix("content-length: "))
        .unwrap()
        .parse()
        .unwrap();
    assert!(length < 32768);
    while bytes.len() < boundary + length {
        let mut buffer = [0; 1024];
        let size = socket.read(&mut buffer).await.unwrap();
        assert_ne!(size, 0);
        bytes.extend_from_slice(&buffer[..size]);
    }
    serde_json::from_slice(&bytes[boundary..boundary + length]).unwrap()
}

async fn respond(socket: &mut TcpStream, body: Value) {
    let body = body.to_string();
    socket
        .write_all(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len(),
            )
            .as_bytes(),
        )
        .await
        .unwrap();
}

fn cursor(before: i64) -> Value {
    json!({"code": 30006, "message": "cursor", "data": {"resumeAfter": 0, "resumeBefore": before}})
}

fn page(sequences: &[i64], scanned: i64) -> Value {
    let mut ordered = sequences.to_vec();
    ordered.sort_unstable();
    json!({"code": 0, "message": "", "data": {
        "items": ordered.iter().map(|seq| json!({"kind": "message", "message": {"threadId": 7, "seq": seq, "createdAt": 1}})).collect::<Vec<_>>(),
        "scannedThrough": scanned, "hasMore": scanned > 1, "resolvedAnchorSeq": null,
    }})
}

fn sequences(result: NativeHistoryResult) -> Vec<i64> {
    result
        .items
        .into_iter()
        .map(|item| match item {
            NativeHistoryItem::Message { message } => message["seq"].as_i64().unwrap(),
            NativeHistoryItem::ServerGap { .. } => panic!("unexpected gap"),
        })
        .collect()
}

#[tokio::test]
async fn consumer_cancel_closes_in_flight_history_http_without_ending_login() {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = ServerSessionState::new();
    origins(&proxy, &format!("http://{}", server.local_addr().unwrap()));
    let owner = owner();
    let history = intent(&owner, &proxy);
    let token = tokio_util::sync::CancellationToken::new();
    let task_token = token.clone();
    let task = tokio::spawn(async move {
        crate::native_db::history_ipc::run_until_cancelled(
            &task_token,
            history.get(NativeHistoryDemand::Latest {
                count: 3,
                known_newest_seq: None,
            }),
        )
        .await
    });
    let (mut socket, _) = tokio::time::timeout(Duration::from_secs(5), server.accept())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(read_query(&mut socket).await, json!({"threadId": 7}));
    token.cancel();
    assert!(tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap()
        .is_none());
    let mut byte = [0];
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(5), socket.read(&mut byte))
            .await
            .unwrap()
            .unwrap(),
        0
    );
    owner
        .capture_database_work()
        .unwrap()
        .assert_current()
        .unwrap();
}

#[tokio::test]
async fn bootstrap_pages_and_cached_around_keep_one_owner_and_physical_connection() {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = ServerSessionState::new();
    origins(&proxy, &format!("http://{}", server.local_addr().unwrap()));
    let owner = owner();
    let history = intent(&owner, &proxy);
    let next_history = intent(&owner, &proxy);
    // Mutating runtime mirrors after intent creation cannot retarget any page.
    origins(&proxy, "http://127.0.0.1:1");
    let serving = tokio::spawn(async move {
        for (query, reply) in [
            (json!({"threadId": 7}), cursor(4)),
            (
                json!({"threadId": 7, "before": 4, "through": 1, "take": 3}),
                page(&[3], 3),
            ),
            (
                json!({"threadId": 7, "before": 3, "through": 1, "take": 2}),
                page(&[2, 1], 1),
            ),
        ] {
            let (mut socket, _) = server.accept().await.unwrap();
            assert_eq!(read_query(&mut socket).await, query);
            respond(&mut socket, reply).await;
        }
    });
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        history.get(NativeHistoryDemand::Latest {
            count: 3,
            known_newest_seq: None,
        }),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(result.has_older);
    assert_eq!(sequences(result), [3]);
    // The remaining page belongs to a new demand, never recursive top-up.
    let next = next_history.get(NativeHistoryDemand::Older { before: 3, count: 2 })
        .await.unwrap();
    assert_eq!(sequences(next), [1, 2]);
    serving.await.unwrap();
    // The local-only opening path must work even with an unreachable origin.
    let local = intent(&owner, &proxy)
        .get(NativeHistoryDemand::LocalLatest { count: 2 })
        .await
        .unwrap();
    assert!(local.has_older && local.has_newer);
    assert_eq!(sequences(local), [2, 3]);
    for (anchor, older_count, newer_count, expected) in [
        (2, 1, 1, vec![2, 3]),
        (1, 1, 1, vec![1, 2]),
        (0, 0, 2, vec![1, 2]),
    ] {
        let local = intent(&owner, &proxy)
            .get(NativeHistoryDemand::LocalAround { anchor, older_count, newer_count })
            .await.unwrap();
        assert_eq!(local.has_older, anchor > 1);
        assert!(local.has_newer);
        assert_eq!(sequences(local), expected);
    }
    // Both legs now use the same cached ranges without contacting the unreachable new origin.
    let result = intent(&owner, &proxy)
        .get(NativeHistoryDemand::Around {
            anchor: 2,
            older_count: 2,
            newer_count: 1,
            known_newest_seq: Some(3),
        })
        .await
        .unwrap();
    assert_eq!(sequences(result), [1, 2, 3]);
    owner
        .with_database(|conn| {
            let writes: i64 = conn
                .query_row("SELECT COUNT(*) FROM message_writes", [], |row| row.get(0))
                .map_err(|e| e.to_string())?;
            assert_eq!(writes, 3);
            let ranges = load_message_ranges(conn, 42, 7)?;
            assert_eq!(ranges.len(), 1);
            assert_eq!((ranges[0].left, ranges[0].right), (0, 3));
            // Keep all bodies but remove coverage for the middle coordinate.
            conn.execute("DELETE FROM message_ranges WHERE user_id=42 AND thread_id=7", [])
                .map_err(|e| e.to_string())?;
            conn.execute("INSERT INTO message_ranges(user_id, thread_id, left_exclusive, right_inclusive, state)
                VALUES (42,7,0,1,'LOCAL_COVERED'), (42,7,2,3,'LOCAL_COVERED')", [])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();
    for (anchor, expected) in [(0, vec![1]), (1, vec![1]), (2, vec![3])] {
        let local = intent(&owner, &proxy)
            .get(NativeHistoryDemand::LocalAround {
                anchor, older_count: 50, newer_count: 50,
            }).await.unwrap();
        assert_eq!(local.has_older, anchor == 2);
        assert!(local.has_newer);
        assert_eq!(sequences(local), expected);
    }
}

#[tokio::test]
async fn local_latest_empty_does_not_bootstrap_or_claim_exhaustion() {
    let proxy = ServerSessionState::new();
    origins(&proxy, "http://127.0.0.1:1");
    let owner = owner();
    let result = intent(&owner, &proxy)
        .get(NativeHistoryDemand::LocalLatest { count: 20 })
        .await
        .unwrap();
    assert!(result.items.is_empty());
    assert!(result.has_older && result.has_newer);
    assert!(!result.failed);
}

#[tokio::test]
async fn newly_created_thread_has_no_known_head() {
    let owner = owner();
    let work = owner.capture_database_work().unwrap();
    assert_eq!(read_native_message_head(&work, 42, 7).await.unwrap(), None);
    assert_eq!(
        read_native_message_head(&work, 42, 8).await.unwrap_err(),
        "thread message progress is not initialized"
    );
}

#[tokio::test]
async fn newer_uses_committed_feed_and_opening_head_without_claiming_coverage() {
    for (feed, cached, opening, expected) in [
        (20, 19, None, 20),
        (19, 19, Some(20), 20),
        (20, 19, Some(18), 20),
        (18, 20, Some(19), 20),
    ] {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = ServerSessionState::new();
        origins(&proxy, &format!("http://{}", server.local_addr().unwrap()));
        let owner = owner();
        owner.with_database(|conn| {
            conn.execute(
                "UPDATE thread_resource_sync SET message_end_seq=?1 WHERE thread_id=7",
                params![feed],
            ).map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE threads SET message_head=?1 WHERE thread_id=7",
                params![cached],
            ).map_err(|e| e.to_string())?;
            assert!(load_message_ranges(conn, 42, 7)?.is_empty());
            Ok(())
        }).unwrap();
        let serving = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            assert_eq!(read_query(&mut socket).await,
                json!({"threadId":7,"after":19,"through":expected,"take":50}));
            respond(&mut socket, page(&[20], 20)).await;
        });
        let result = tokio::time::timeout(Duration::from_secs(5),
            intent(&owner, &proxy).get_with_head(
                NativeHistoryDemand::Newer { after: 19, count: 50 }, opening,
            ),
        ).await.unwrap().unwrap();
        assert_eq!(sequences(result), [20]);
        serving.await.unwrap();
        let work = owner.capture_database_work().unwrap();
        assert_eq!(read_native_message_head(&work, 42, 7).await.unwrap(), Some(20));
        // A later stale opening must not lower the retained bound, even without HTTP work.
        intent(&owner, &proxy).get_with_head(
            NativeHistoryDemand::Newer { after: 20, count: 50 }, Some(18),
        ).await.unwrap();
        assert_eq!(read_native_message_head(&work, 42, 7).await.unwrap(), Some(20));
    }
}

#[tokio::test]
async fn cursor_recovery_finishes_without_recursive_api_retry() {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = ServerSessionState::new();
    origins(&proxy, &format!("http://{}", server.local_addr().unwrap()));
    let owner = owner();
    let history = intent(&owner, &proxy);
    let serving = tokio::spawn(async move {
        let (mut first, _) = server.accept().await.unwrap();
        assert_eq!(read_query(&mut first).await["before"], 4);
        respond(&mut first, cursor(3)).await;
        assert!(tokio::time::timeout(Duration::from_millis(100), server.accept()).await.is_err());
    });
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        history.get(NativeHistoryDemand::Latest {
            count: 2,
            known_newest_seq: Some(3),
        }),
    )
    .await
    .unwrap();
    assert!(result.unwrap_err().contains("outside the authorized coordinate space"));
    serving.await.unwrap();
}

#[tokio::test]
async fn clipped_completion_covers_empty_history_without_another_request() {
    // The server stopped scanning at 2 although the demand reached 1: nothing
    // exists below its scan, so (0,1] is empty covered history and not a gap.
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = ServerSessionState::new();
    origins(&proxy, &format!("http://{}", server.local_addr().unwrap()));
    let owner = owner();
    let history = intent(&owner, &proxy);
    let serving = tokio::spawn(async move {
        let (mut socket, _) = server.accept().await.unwrap();
        assert_eq!(read_query(&mut socket).await,
            json!({"threadId": 7, "before": 4, "through": 1, "take": 2}));
        respond(&mut socket, json!({"code": 0, "message": "", "data": {
            "items": [
                {"kind":"message","message":{"threadId": 7, "seq": 2, "createdAt": 1}},
                {"kind":"message","message":{"threadId": 7, "seq": 3, "createdAt": 1}}
            ],
            "scannedThrough": 2, "hasMore": false, "resolvedAnchorSeq": null
        }})).await;
        assert!(tokio::time::timeout(Duration::from_millis(100), server.accept()).await.is_err());
    });
    let result = tokio::time::timeout(Duration::from_secs(5), history.get(
        NativeHistoryDemand::Latest { count: 2, known_newest_seq: Some(3) },
    )).await.unwrap().unwrap();
    assert!(!result.has_older);
    assert_eq!(sequences(result), [2, 3]);
    let below = intent(&owner, &proxy)
        .get(NativeHistoryDemand::Older { before: 2, count: 2 })
        .await.unwrap();
    assert!(!below.has_older);
    assert!(sequences(below).is_empty());
    serving.await.unwrap();
    let ranges = owner.with_database(|conn| load_message_ranges(conn, 42, 7)).unwrap();
    assert_eq!(ranges.len(), 1);
    assert_eq!((ranges[0].left, ranges[0].right, ranges[0].state),
        (0, 3, MessageRangeState::LocalCovered));
}

#[tokio::test]
async fn items_beyond_the_reported_scan_are_rejected_without_committing() {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = ServerSessionState::new();
    origins(&proxy, &format!("http://{}", server.local_addr().unwrap()));
    let owner = owner();
    let history = intent(&owner, &proxy);
    let serving = tokio::spawn(async move {
        let (mut socket, _) = server.accept().await.unwrap();
        read_query(&mut socket).await;
        respond(&mut socket, json!({"code": 0, "message": "", "data": {
            "items": [
                {"kind":"message","message":{"threadId": 7, "seq": 1, "createdAt": 1}},
                {"kind":"message","message":{"threadId": 7, "seq": 3, "createdAt": 1}}
            ],
            "scannedThrough": 2, "hasMore": false, "resolvedAnchorSeq": null
        }})).await;
    });
    let result = tokio::time::timeout(Duration::from_secs(5), history.get(
        NativeHistoryDemand::Latest { count: 2, known_newest_seq: Some(3) },
    )).await.unwrap();
    assert!(result.unwrap_err().contains("escaped the reported scan"));
    serving.await.unwrap();
    owner.with_database(|conn| {
        let stored: i64 = conn
            .query_row("SELECT COUNT(*) FROM messages", [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        assert_eq!(stored, 0);
        assert!(load_message_ranges(conn, 42, 7)?.is_empty());
        Ok(())
    }).unwrap();
}

async fn cancellation_drops_history_body(repair: bool) {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = ServerSessionState::new();
    origins(&proxy, &format!("http://{}", server.local_addr().unwrap()));
    let owner = owner();
    let history = intent(&owner, &proxy);
    let (ready, waiting) = tokio::sync::oneshot::channel();
    let serving = tokio::spawn(async move {
        let (mut socket, _) = server.accept().await.unwrap();
        read_query(&mut socket).await;
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nConnection: close\r\n\r\n{")
            .await
            .unwrap();
        ready.send(()).unwrap();
        let mut byte = [0];
        let closed = tokio::time::timeout(Duration::from_secs(2), socket.read(&mut byte))
            .await
            .expect("cancelled history request must terminate its transport");
        match closed {
            Ok(0) => {}
            Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => {}
            other => panic!("expected EOF or reset after cancellation, got {other:?}"),
        }
    });
    let fetching = tokio::spawn(history.get(NativeHistoryDemand::Latest {
        count: 1,
        known_newest_seq: Some(3),
    }));
    tokio::time::timeout(Duration::from_secs(2), waiting)
        .await
        .unwrap()
        .unwrap();
    // A suspended HTTP query holds no SQL lock.
    owner
        .with_database(|conn| {
            conn.execute("INSERT INTO message_writes VALUES(99)", [])
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
        .unwrap();
    let expected = if repair {
        owner.invalidate_database_work().unwrap();
        "native cache work superseded"
    } else {
        owner.end().unwrap();
        "native login superseded"
    };
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(2), fetching)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err(),
        expected
    );
    serving.await.unwrap();
    if repair {
        owner
            .with_database(|conn| {
                let count: i64 = conn
                    .query_row("SELECT COUNT(*) FROM messages", [], |row| row.get(0))
                    .map_err(|e| e.to_string())?;
                assert_eq!(count, 0);
                Ok(())
            })
            .unwrap();
    }
}

#[tokio::test]
async fn ending_login_cancels_history_transport() {
    cancellation_drops_history_body(false).await;
}

#[tokio::test]
async fn repairing_cache_cancels_history_transport_without_ending_login() {
    cancellation_drops_history_body(true).await;
}

#[tokio::test]
async fn invalid_page_does_not_commit_messages_or_coverage() {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = ServerSessionState::new();
    origins(&proxy, &format!("http://{}", server.local_addr().unwrap()));
    let owner = owner();
    let history = intent(&owner, &proxy);
    let serving = tokio::spawn(async move {
        let (mut socket, _) = server.accept().await.unwrap();
        read_query(&mut socket).await;
        let mut reply = page(&[3], 3);
        reply["data"]["items"][0]["message"]["threadId"] = json!(99);
        respond(&mut socket, reply).await;
    });
    let error = tokio::time::timeout(
        Duration::from_secs(5),
        history.get(NativeHistoryDemand::Latest {
            count: 1,
            known_newest_seq: Some(3),
        }),
    )
    .await
    .unwrap()
    .unwrap_err();
    assert!(error.contains("another thread"));
    serving.await.unwrap();
    owner
        .with_database(|conn| {
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM messages", [], |row| row.get(0))
                .map_err(|e| e.to_string())?;
            assert_eq!(count, 0);
            assert!(load_message_ranges(conn, 42, 7)?.is_empty());
            Ok(())
        })
        .unwrap();
}
