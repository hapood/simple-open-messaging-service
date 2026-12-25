use super::{playback_range, stream_video, valid_source_path, CHUNK_BYTES};
use crate::media_cache::{requested_range, CachedRangeResponse};
use tokio::io::AsyncReadExt;
use tokio::net::{TcpListener, TcpStream};

#[tokio::test]
async fn one_response_spans_multiple_cache_windows_even_for_plain_get_and_seeks() {
    let total = CHUNK_BYTES + 37;
    for (request, start, end) in [
        (None, 0, total),
        (Some("bytes=0-"), 0, total),
        (Some("bytes=7-1048600"), 7, 1048601),
        (Some("bytes=-1048577"), 36, total),
        (Some("bytes=1048576-"), CHUNK_BYTES, total),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (mut socket, _) = listener.accept().await.unwrap();
        let serve = async move {
            stream_video(&mut socket, request, |value| async move {
                let window = requested_range(&value, total).unwrap();
                assert!(window.end - window.start <= CHUNK_BYTES);
                Ok(CachedRangeResponse {
                    status: 206,
                    content_type: None,
                    content_range: Some(format!(
                        "bytes {}-{}/{}",
                        window.start,
                        window.end - 1,
                        total
                    )),
                    accept_ranges: None,
                    bytes: (window.start..window.end).map(|i| i as u8).collect(),
                })
            })
            .await
            .unwrap();
        };
        let mut response = Vec::new();
        let (_, read) = tokio::join!(serve, client.read_to_end(&mut response));
        read.unwrap();
        let offset = response.windows(4).position(|s| s == b"\r\n\r\n").unwrap() + 4;
        let headers = std::str::from_utf8(&response[..offset]).unwrap();
        assert!(headers.contains(&format!("Content-Length: {}\r\n", end - start)));
        if request.is_some() {
            assert!(headers.starts_with("HTTP/1.1 206"));
            assert!(headers.contains(&format!(
                "Content-Range: bytes {start}-{}/{total}\r\n",
                end - 1
            )));
        } else {
            assert!(headers.starts_with("HTTP/1.1 200"));
            assert!(!headers.contains("\r\nContent-Range:"));
        }
        assert!(response[offset..]
            .iter()
            .copied()
            .eq((start..end).map(|i| i as u8)));
    }
}

#[test]
fn playback_ranges_are_bounded_before_materializing_video_bytes() {
    assert_eq!(playback_range("bytes=0-"), "bytes=0-1048575");
    assert_eq!(playback_range("bytes=1048576-"), "bytes=1048576-2097151");
    assert_eq!(playback_range("bytes=0-253769002"), "bytes=0-1048575");
    assert_eq!(playback_range("bytes=10-20"), "bytes=10-20");
    assert_eq!(playback_range("bytes=-1024"), "bytes=-1024");
    assert_eq!(playback_range("bytes=20-10"), "bytes=20-10");
    assert_eq!(playback_range("bytes=0-10,20-30"), "bytes=0-10,20-30");
}

#[test]
fn native_video_source_is_confined_to_canonical_upload_paths() {
    let digest = format!("abcd{}", "ef".repeat(30));
    assert!(valid_source_path(&format!(
        "/uploads/msg-assets/ab/cd/{digest}"
    )));
    assert!(valid_source_path(&format!(
        "/uploads/msg-assets/ab/cd/{digest}?threadId=1&seq=6"
    )));
    assert!(!valid_source_path(&format!(
        "/uploads/msg-assets/ab/cd/{digest}?threadId=1&seq=6&token=leak"
    )));
    assert!(!valid_source_path(&format!(
        "/uploads/msg-assets/aa/cd/{digest}"
    )));
    assert!(!valid_source_path("https://example.com/video.mp4"));
    assert!(!valid_source_path("/uploads/../private/key"));
    assert!(!valid_source_path("/uploads/video.mp4?token=leak"));
    assert!(!valid_source_path("/uploads\\video.mp4"));
}
