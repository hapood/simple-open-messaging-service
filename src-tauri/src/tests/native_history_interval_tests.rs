use super::*;
use crate::login_connection::LoginConnection;
use crate::login_session_store::LoginSessionId;
use serde_json::json;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn intent(origin: &str) -> NativeHistoryIntent {
    let conn = Connection::open_in_memory().unwrap();
    crate::native_db::create_cache_schema(&conn).unwrap();
    crate::native_db::thread_store::insert_test_thread(&conn, 42, 7, 3);
    conn.execute("INSERT INTO message_ranges(user_id,thread_id,left_exclusive,right_inclusive,state) VALUES(42,7,0,100,'SERVER_PENDING')", []).unwrap();
    let owner = LoginConnection::preparing(
        LoginSessionId::try_from(uuid::Uuid::new_v4().to_string()).unwrap(),
        conn,
    );
    owner
        .begin_activation()
        .unwrap()
        .commit("interval-token".into())
        .unwrap();
    let proxy = ServerSessionState::new();
    proxy.routes.replace(origin.into(), None);
    let work = owner.capture_database_work().unwrap();
    NativeHistoryIntent {
        request: LoginRequest::capture(&proxy, owner).unwrap(),
        work,
        thread_id: 7,
    }
}

#[tokio::test]
async fn origin_stream_forwards_only_matching_readiness_and_wakes_without_fetching() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let history = intent(&format!("http://{}", listener.local_addr().unwrap()));
    let (send, mut receive) = tokio::sync::mpsc::unbounded_channel();
    let channel = tauri::ipc::Channel::new(move |body| {
        send.send(body.deserialize::<Value>().unwrap()).unwrap();
        Ok(())
    });
    let task = tokio::spawn(history.observe_origin(0, 79, channel));
    tokio::time::timeout(Duration::from_secs(5), async {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = [0; 4096];
        let size = stream.read(&mut request).await.unwrap();
        let headers = String::from_utf8_lossy(&request[..size]);
        assert!(headers.starts_with(
            "GET /api/v1/message/quote-origin?threadId=7&namespaceId=0&originSeq=79 "
        ));
        assert!(headers
            .to_lowercase()
            .contains("authorization: bearer interval-token"));
        stream
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        for (event, thread, namespace, seq) in [
            ("other", 7, 0, 79),
            ("quote-origin", 8, 0, 79),
            ("quote-origin", 7, 1, 79),
            ("quote-origin", 7, 0, 80),
            ("quote-origin", 7, 0, 79),
            ("quote-origin", 7, 0, 79),
        ] {
            let data = json!({"threadId":thread,"namespaceId":namespace,"originSeq":seq});
            stream
                .write_all(format!("event: {event}\ndata: {data}\n\n").as_bytes())
                .await
                .unwrap();
        }
        for _ in 0..2 {
            assert_eq!(
                receive.recv().await.unwrap(),
                json!({
                    "state":"quoteOrigin", "thread_id":7, "namespace_id":0, "origin_seq":79
                })
            );
        }
        drop(stream);
        assert!(task.await.unwrap().is_err());
        assert!(receive.recv().await.is_none());
        assert!(
            tokio::time::timeout(Duration::from_millis(50), listener.accept())
                .await
                .is_err()
        );
    })
    .await
    .unwrap();
}

#[test]
fn coordinates_are_clipped() {
    let bounds = MessageInterval {
        left: 20,
        right: 80,
    };
    assert!(notification(&json!({"threadId":8,"left":20,"right":80}), 7, bounds).is_none());
    let interval = notification(&json!({"threadId":7,"left":0,"right":100}), 7, bounds).unwrap();
    assert_eq!((interval.left, interval.right), (20, 80));
}

#[tokio::test]
async fn consumer_cancellation_fences_queued_database_commit_without_ending_session() {
    let mut intent = intent("http://127.0.0.1:1");
    let token = intent.isolate_consumer();
    let owner = intent.work.owner().clone();
    token.cancel();
    let result = commit_native_message_page(
        intent.work.clone(),
        42,
        7,
        Some(MessageInterval {
            left: 20,
            right: 80,
        }),
        vec![],
        vec![],
        None,
    )
    .await;
    assert!(result.is_err());
    owner.assert_active().unwrap();
    owner
        .capture_database_work()
        .unwrap()
        .assert_current()
        .unwrap();
}
