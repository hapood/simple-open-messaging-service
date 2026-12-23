use super::*;

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub(crate) enum HistoryIntervalEvent {
    Interval {
        thread_id: i64,
        left: i64,
        right: i64,
    },
    QuoteOrigin {
        thread_id: i64,
        namespace_id: i64,
        origin_seq: i64,
    },
    Failed {
        reason: String,
    },
}

fn notification(data: &Value, thread_id: i64, bounds: MessageInterval) -> Option<MessageInterval> {
    if data.get("threadId")?.as_i64()? != thread_id {
        return None;
    }
    let left = data.get("left")?.as_i64()?.max(bounds.left);
    let right = data.get("right")?.as_i64()?.min(bounds.right);
    (left < right).then_some(MessageInterval { left, right })
}

impl NativeHistoryIntent {
    /// Pure observation: no page query or cache mutation.
    pub(crate) async fn observe_interval(
        self,
        left: i64,
        right: i64,
        events: tauri::ipc::Channel<HistoryIntervalEvent>,
    ) -> Result<(), String> {
        if left < 0 || left >= right || right >= 9_007_199_254_740_991 {
            return Err("invalid history interval".into());
        }
        stream_intervals(
            self.work,
            self.request,
            self.thread_id,
            MessageInterval { left, right },
            events,
        )
        .await
    }

    pub(crate) async fn observe_origin(
        self,
        namespace_id: i64,
        origin_seq: i64,
        events: tauri::ipc::Channel<HistoryIntervalEvent>,
    ) -> Result<(), String> {
        let thread_id = self.thread_id;
        let path = format!(
            "/api/v1/message/quote-origin?threadId={thread_id}&namespaceId={namespace_id}&originSeq={origin_seq}"
        );
        stream_history(self.work, self.request, path, |frame| {
            if frame.event == "quote-origin"
                && frame.data["threadId"].as_i64() == Some(thread_id)
                && frame.data["namespaceId"].as_i64() == Some(namespace_id)
                && frame.data["originSeq"].as_i64() == Some(origin_seq)
            {
                events
                    .send(HistoryIntervalEvent::QuoteOrigin {
                        thread_id,
                        namespace_id,
                        origin_seq,
                    })
                    .map_err(|error| error.to_string())?;
            }
            Ok(())
        })
        .await
    }
}

async fn stream_intervals(
    work: DatabaseWork,
    request: LoginRequest,
    thread_id: i64,
    bounds: MessageInterval,
    observer: tauri::ipc::Channel<HistoryIntervalEvent>,
) -> Result<(), String> {
    let path = format!(
        "/api/v1/message/history-interval?threadId={thread_id}&left={}&right={}",
        bounds.left, bounds.right
    );
    stream_history(work, request, path, |frame| {
        if frame.event == "MESSAGE_HISTORY_INTERVAL" {
            if let Some(interval) = notification(&frame.data, thread_id, bounds) {
                observer
                    .send(HistoryIntervalEvent::Interval {
                        thread_id,
                        left: interval.left,
                        right: interval.right,
                    })
                    .map_err(|error| error.to_string())?;
            }
        }
        Ok(())
    })
    .await
}

async fn stream_history(
    work: DatabaseWork,
    request: LoginRequest,
    path: String,
    receive: impl Fn(crate::sse::ParsedFrame) -> Result<(), String>,
) -> Result<(), String> {
    work.assert_current().map_err(|e| e.to_string())?;
    let endpoint = request.endpoint()?;
    let attempt = async {
        let response = crate::http_stream::open(
            endpoint
                .client
                .get(format!("{}{path}", endpoint.origin))
                .bearer_auth(&endpoint.credential)
                .header("accept", "text/event-stream"),
        )
        .await
        .map_err(|e| format!("history interval stream: {e:?}"))?;
        if matches!(response.status().as_u16(), 401 | 403 | 404) {
            return Ok(None);
        }
        if !response.status().is_success() {
            return Err("history interval stream rejected".into());
        }
        let mut body = crate::http_stream::Body::new(response);
        let mut framer = crate::sse::sse_framer::SseFramer::with_limit(64 * 1024);
        while let Some(bytes) = body
            .next()
            .await
            .map_err(|e| format!("history interval receive: {e:?}"))?
        {
            work.assert_current().map_err(|e| e.to_string())?;
            for byte in bytes {
                let Some(frame) = framer.push(byte).map_err(str::to_owned)? else {
                    continue;
                };
                if let Some(frame) = crate::sse::parse_sse_frame(&frame) {
                    if frame.event == "MESSAGE_HISTORY_INTERVAL_EVICTED" {
                        return Ok(Some(false));
                    }
                    receive(frame)?;
                }
            }
        }
        Ok::<Option<bool>, String>(Some(true))
    }
    .await;
    // Pure observation shares the component contract: terminal transport errors
    // are surfaced for explicit retry, rather than silently retrying only native.
    return match attempt {
        Err(reason) => Err(reason),
        Ok(None) => Err("history interval authorization ended".into()),
        Ok(Some(false)) => Err("history interval subscription evicted".into()),
        Ok(Some(true)) => Err("history interval connection ended".into()),
    };
}

#[cfg(test)]
#[path = "../tests/native_history_interval_tests.rs"]
mod tests;
