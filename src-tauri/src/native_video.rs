use crate::{media_cache, ServerSessionState};
use serde::Serialize;
use std::{collections::HashMap, sync::Arc};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{OnceCell, RwLock};

const CHUNK_BYTES: u64 = 1024 * 1024;
const MAX_HEADERS: usize = 16 * 1024;
static VIDEO_HUB: OnceCell<Arc<VideoHub>> = OnceCell::const_new();

type Routes = Arc<RwLock<HashMap<String, (String, tokio_util::sync::CancellationToken)>>>;

struct VideoHub {
    port: u16,
    routes: Routes,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeVideoStream {
    stream_url: String,
}

/** Register a capability on the process-wide loopback Range server backed by the authoritative Rust
 * media cache. The OS chooses one port once per app process; all videos and concurrent Range requests
 * share that listener. The unguessable route, rather than the port, is the security boundary. */
#[tauri::command]
pub(crate) async fn create_native_video_stream(
    app: tauri::AppHandle,
    proxy: tauri::State<'_, ServerSessionState>,
    path: String,
) -> Result<NativeVideoStream, String> {
    if !valid_source_path(&path) {
        return Err("native video requires a safe /uploads/* path".into());
    }
    let app_for_hub = app.clone();
    let proxy_for_hub = proxy.inner().clone();
    let hub = VIDEO_HUB
        .get_or_try_init(|| async move { start_hub(app_for_hub, proxy_for_hub).await })
        .await?;
    let mut capability = [0u8; 32];
    getrandom::getrandom(&mut capability)
        .map_err(|error| format!("create native video capability: {error}"))?;
    let capability = capability
        .iter()
        .map(|value| format!("{value:02x}"))
        .collect::<String>();
    let video_route = format!("/video/{capability}");
    let login = crate::native_db::active_login()?;
    let mut routes = hub.routes.write().await;
    routes.retain(|_, (_, cancel)| !cancel.is_cancelled());
    login.assert_active().map_err(|e| e.to_string())?;
    routes.insert(capability, (path, login.cancellation()));
    Ok(NativeVideoStream {
        stream_url: format!("http://localhost:{}{video_route}", hub.port),
    })
}

async fn start_hub(
    app: tauri::AppHandle,
    proxy: ServerSessionState,
) -> Result<Arc<VideoHub>, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|error| format!("bind video loopback: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("read video loopback address: {error}"))?
        .port();
    let routes = Arc::new(RwLock::new(HashMap::new()));
    let hub = Arc::new(VideoHub {
        port,
        routes: routes.clone(),
    });
    tauri::async_runtime::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let app = app.clone();
            let proxy = proxy.clone();
            let routes = routes.clone();
            tauri::async_runtime::spawn(async move {
                let _ = serve(socket, app, proxy, routes).await;
            });
        }
    });
    Ok(hub)
}

fn valid_source_path(path: &str) -> bool {
    if path.contains("..") || path.contains('\\') || path.contains('#') {
        return false;
    }
    let (pathname, query) = path.split_once('?').unwrap_or((path, ""));
    if !query.is_empty() {
        let fields = query.split('&').collect::<Vec<_>>();
        if fields.len() != 2
            || !fields
                .iter()
                .zip(["threadId=", "seq="])
                .all(|(field, prefix)| {
                    field.strip_prefix(prefix).is_some_and(|value| {
                        !value.starts_with('0') && value.parse::<u64>().is_ok_and(|id| id > 0)
                    })
                })
        {
            return false;
        }
    }
    let Some(rest) = pathname.strip_prefix("/uploads/msg-assets/") else {
        return false;
    };
    let parts = rest.split('/').collect::<Vec<_>>();
    if parts.len() != 3 {
        return false;
    }
    let digest = parts[2];
    let lower_hex = |value: &str| {
        value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    };
    parts[0].len() == 2
        && parts[1].len() == 2
        && digest.len() == 64
        && lower_hex(parts[0])
        && lower_hex(parts[1])
        && lower_hex(digest)
        && digest.starts_with(parts[0])
        && digest[2..].starts_with(parts[1])
}

// WebViews start playback with bytes=0-. The cache materializes each response before publishing it,
// so bound each interval to avoid buffering the entire video before delivering its first frame.
fn playback_range(value: &str) -> String {
    let Some((start, end)) = value
        .strip_prefix("bytes=")
        .and_then(|range| range.split_once('-'))
    else {
        return value.to_string();
    };
    let Ok(start) = start.parse::<u64>() else {
        return value.to_string();
    };
    let limit = start.saturating_add(CHUNK_BYTES - 1);
    let end = if end.is_empty() {
        limit
    } else {
        match end.parse::<u64>() {
            Ok(end) if end >= start => end.min(limit),
            _ => return value.to_string(),
        }
    };
    format!("bytes={start}-{end}")
}

async fn serve(
    mut socket: TcpStream,
    app: tauri::AppHandle,
    proxy: ServerSessionState,
    routes: Routes,
) -> Result<(), String> {
    let mut request = Vec::new();
    let header_end = loop {
        if request.len() >= MAX_HEADERS {
            return respond(&mut socket, 431, "text/plain", &[], &[]).await;
        }
        let mut chunk = [0u8; 2048];
        let read = socket
            .read(&mut chunk)
            .await
            .map_err(|error| format!("read native video request: {error}"))?;
        if read == 0 {
            return Ok(());
        }
        request.extend_from_slice(&chunk[..read]);
        if let Some(index) = request.windows(4).position(|value| value == b"\r\n\r\n") {
            break index + 4;
        }
    };
    let headers = std::str::from_utf8(&request[..header_end])
        .map_err(|_| "native video request headers are not UTF-8".to_string())?;
    let mut lines = headers.split("\r\n");
    let mut request_line = lines.next().unwrap_or("").split_whitespace();
    let method = request_line.next().unwrap_or("");
    let route = request_line.next().unwrap_or("");
    let capability = route.strip_prefix("/video/").unwrap_or_default();
    let source = routes.read().await.get(capability).cloned();
    let Some((path, cancel)) = source.filter(|(_, cancel)| !cancel.is_cancelled()) else {
        return respond(&mut socket, 404, "text/plain", &[], &[]).await;
    };
    if method == "OPTIONS" {
        return respond(&mut socket, 204, "text/plain", &[], &[]).await;
    }
    if method != "GET" {
        return respond(&mut socket, 404, "text/plain", &[], &[]).await;
    }
    let range = lines.find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("range").then(|| value.trim())
    });
    let fetch = |range: String| {
        let (app, proxy, path) = (&app, &proxy, &path);
        async move { media_cache::get_or_fetch_range(app, proxy, path, &range).await }
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Ok(()),
        result = stream_video(&mut socket, range, fetch) => result,
    }
}

// A cache window is not an HTTP response boundary. Chromium may stop reading at the
// first short 206 rather than requesting the remainder. Advertise the entire requested
// interval once and pull the next bounded window only after the socket accepts this one.
async fn stream_video<F, Fut>(
    socket: &mut TcpStream,
    range: Option<&str>,
    fetch: F,
) -> Result<(), String>
where
    F: Fn(String) -> Fut,
    Fut: std::future::Future<Output = Result<media_cache::CachedRangeResponse, String>>,
{
    let requested = range.unwrap_or("bytes=0-");
    if media_cache::requested_range(requested, u64::MAX).is_none() {
        return respond(socket, 416, "text/plain", &[], &[]).await;
    }
    // Resolve a large suffix from a length probe instead of materializing it all.
    let probe = requested
        .strip_prefix("bytes=-")
        .and_then(|n| n.parse::<u64>().ok())
        .is_some_and(|n| n > CHUNK_BYTES);
    let first = if probe {
        "bytes=0-0".into()
    } else {
        playback_range(requested)
    };
    let Ok(mut media) = fetch(first).await else {
        return respond(socket, 502, "text/plain", &[], &[]).await;
    };
    let mime = media.content_type.as_deref().unwrap_or("video/mp4");
    if media.status != 206 {
        let mut extra = vec![("Accept-Ranges", "bytes")];
        if let Some(value) = media.content_range.as_deref() {
            extra.push(("Content-Range", value));
        }
        return respond(socket, media.status, mime, &media.bytes, &extra).await;
    }
    let Some((_, _, total)) = media
        .content_range
        .as_deref()
        .and_then(media_cache::parse_content_range)
    else {
        return respond(socket, 502, "text/plain", &[], &[]).await;
    };
    let Some(span) = media_cache::requested_range(requested, total) else {
        return respond(socket, 416, "text/plain", &[], &[]).await;
    };
    let content_range = format!("bytes {}-{}/{}", span.start, span.end - 1, total);
    let mut extra = vec![("Accept-Ranges", "bytes")];
    if range.is_some() {
        extra.push(("Content-Range", &content_range));
    }
    let mut cursor = span.start;
    if probe {
        media = fetch(playback_range(&format!("bytes={cursor}-{}", span.end - 1))).await?;
    }
    loop {
        let interval = media
            .content_range
            .as_deref()
            .and_then(media_cache::parse_content_range);
        let next = cursor
            .checked_add(media.bytes.len() as u64)
            .ok_or("video range overflow")?;
        if media.status != 206
            || next <= cursor
            || next > span.end
            || interval != Some((cursor, next, total))
        {
            if cursor == span.start {
                return respond(socket, 502, "text/plain", &[], &[]).await;
            }
            return Err("inconsistent video cache window".into());
        }
        if cursor == span.start {
            let status = if range.is_some() { 206 } else { 200 };
            respond_head(
                socket,
                status,
                media.content_type.as_deref().unwrap_or("video/mp4"),
                span.end - span.start,
                &extra,
            )
            .await?;
        }
        socket
            .write_all(&media.bytes)
            .await
            .map_err(|e| e.to_string())?;
        cursor = next;
        if cursor == span.end {
            return Ok(());
        }
        media = fetch(playback_range(&format!("bytes={cursor}-{}", span.end - 1))).await?;
    }
}

async fn respond(
    socket: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
    extra: &[(&str, &str)],
) -> Result<(), String> {
    respond_head(socket, status, content_type, body.len() as u64, extra).await?;
    socket.write_all(body).await.map_err(|e| e.to_string())
}

async fn respond_head(
    socket: &mut TcpStream,
    status: u16,
    content_type: &str,
    length: u64,
    extra: &[(&str, &str)],
) -> Result<(), String> {
    let extra = extra
        .iter()
        .map(|(name, value)| format!("{name}: {value}\r\n"))
        .collect::<String>();
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        400 => "Bad Request",
        404 => "Not Found",
        413 => "Payload Too Large",
        416 => "Range Not Satisfiable",
        431 => "Request Header Fields Too Large",
        502 => "Bad Gateway",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Range\r\nAccess-Control-Expose-Headers: Accept-Ranges, Content-Length, Content-Range\r\nConnection: close\r\n{extra}\r\n",
        length,
    );
    socket
        .write_all(head.as_bytes())
        .await
        .map_err(|error| format!("write native video response headers: {error}"))
}

#[cfg(test)]
#[path = "tests/native_video_tests.rs"]
mod tests;
