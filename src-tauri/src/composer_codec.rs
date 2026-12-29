//! Pure composer codecs, preview presentation and shared policy constants.
//! Verified against `shared/fixtures/composer-session.json` alongside TypeScript.

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const COMPOSER_ALL_MENTION_ID: &str = "somfp:audience:all";
const MESSAGE_PREVIEW_MAX_UTF16_UNITS: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerPolicy {
    pub empty_draft_hold_ms: u64,
    pub non_empty_draft_hold_ms: u64,
    pub min_voice_record_ms: u64,
    pub max_voice_record_secs: u64,
    pub link_debounce_ms: u64,
}

pub const COMPOSER_POLICY: ComposerPolicy = ComposerPolicy {
    empty_draft_hold_ms: 320,
    non_empty_draft_hold_ms: 500,
    min_voice_record_ms: 500,
    max_voice_record_secs: 60,
    link_debounce_ms: 500,
};

pub const fn voice_hold_threshold_ms(has_draft: bool) -> u64 {
    if has_draft {
        COMPOSER_POLICY.non_empty_draft_hold_ms
    } else {
        COMPOSER_POLICY.empty_draft_hold_ms
    }
}

pub const fn is_composer_voice_too_short(duration_ms: u64) -> bool {
    duration_ms < COMPOSER_POLICY.min_voice_record_ms
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ComposerSegment {
    Text { text: String },
    Mention { id: String, label: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessagePreviewPresentation {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
}

/// Merge adjacent text runs and drop empty text nodes so segment lists stay canonical.
pub fn normalize_composer_segments(segments: &[ComposerSegment]) -> Vec<ComposerSegment> {
    let mut out: Vec<ComposerSegment> = Vec::new();
    for segment in segments {
        match segment {
            ComposerSegment::Text { text } => {
                if text.is_empty() {
                    continue;
                }
                append_text_run(&mut out, text);
            }
            ComposerSegment::Mention { id, label } => {
                if !id.is_empty() && !label.is_empty() {
                    out.push(ComposerSegment::Mention {
                        id: id.clone(),
                        label: label.clone(),
                    });
                } else if !label.is_empty() {
                    append_text_run(&mut out, &format!("@{label}"));
                }
            }
        }
    }
    out
}

fn append_text_run(out: &mut Vec<ComposerSegment>, piece: &str) {
    if piece.is_empty() {
        return;
    }
    if let Some(ComposerSegment::Text { text }) = out.last_mut() {
        text.push_str(piece);
    } else {
        out.push(ComposerSegment::Text {
            text: piece.to_owned(),
        });
    }
}

pub fn has_non_whitespace_segments(segments: &[ComposerSegment]) -> bool {
    segments.iter().any(|segment| match segment {
        ComposerSegment::Mention { id, label } => !id.is_empty() && !label.is_empty(),
        ComposerSegment::Text { text } => !text.trim().is_empty(),
    })
}

pub fn trim_composer_segments(segments: &[ComposerSegment]) -> Vec<ComposerSegment> {
    let mut normalized = normalize_composer_segments(segments);
    if normalized.is_empty() {
        return Vec::new();
    }
    let mut start = 0;
    while start < normalized.len() {
        match &normalized[start] {
            ComposerSegment::Text { text } => {
                let trimmed = text.trim_start();
                if !trimmed.is_empty() {
                    normalized[start] = ComposerSegment::Text {
                        text: trimmed.to_owned(),
                    };
                    break;
                }
                start += 1;
            }
            ComposerSegment::Mention { .. } => break,
        }
    }
    if start >= normalized.len() {
        return Vec::new();
    }
    let mut end = normalized.len() - 1;
    while end >= start {
        match &normalized[end] {
            ComposerSegment::Text { text } => {
                let trimmed = text.trim_end();
                if !trimmed.is_empty() {
                    normalized[end] = ComposerSegment::Text {
                        text: trimmed.to_owned(),
                    };
                    break;
                }
                if end == 0 {
                    return Vec::new();
                }
                end -= 1;
            }
            ComposerSegment::Mention { .. } => break,
        }
    }
    normalized[start..=end].to_vec()
}

pub fn serialize_composer_segments(segments: &[ComposerSegment]) -> String {
    let mut out = String::new();
    for segment in normalize_composer_segments(segments) {
        match segment {
            ComposerSegment::Text { text } => out.push_str(&escape_composer_plain_text(&text)),
            ComposerSegment::Mention { id, label } => {
                if id == COMPOSER_ALL_MENTION_ID {
                    out.push_str(&format!(
                        "[@{}](somfp://audience/all)",
                        escape_label(&label)
                    ));
                } else if let Some(token) = try_serialize_user_chip_entity(&label, &id) {
                    out.push_str(&token);
                } else {
                    out.push_str(&escape_composer_plain_text(&format!("@{label}")));
                }
            }
        }
    }
    out
}

pub fn parse_composer_segments(canonical: &str) -> Vec<ComposerSegment> {
    let bytes = canonical.as_bytes();
    let mut segments: Vec<ComposerSegment> = Vec::new();
    let mut text = String::new();
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
            text.push('\\');
            i += 2;
            continue;
        }
        if bytes[i] == b'\\' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            text.push('[');
            i += 2;
            continue;
        }
        if bytes[i] == b'[' {
            if let Some((mention, end)) = parse_entity_at(canonical, i) {
                if !text.is_empty() {
                    append_text_run(&mut segments, &text);
                    text.clear();
                }
                segments.push(mention);
                i = end;
                continue;
            }
        }
        let ch = canonical[i..].chars().next().unwrap();
        text.push(ch);
        i += ch.len_utf8();
    }
    if !text.is_empty() {
        append_text_run(&mut segments, &text);
    }
    segments
}

pub fn composer_canonical_to_display_text(canonical: &str) -> String {
    let mut out = String::new();
    for segment in parse_composer_segments(canonical) {
        match segment {
            ComposerSegment::Text { text } => out.push_str(&text),
            ComposerSegment::Mention { label, .. } => {
                out.push('@');
                out.push_str(&label);
            }
        }
    }
    out
}

pub fn escape_composer_plain_text(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            out.push_str("\\\\");
            i += 1;
            continue;
        }
        if bytes[i] == b'[' && parse_entity_at(text, i).is_some() {
            out.push_str("\\[");
            i += 1;
            continue;
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn try_serialize_user_chip_entity(label: &str, chip_id: &str) -> Option<String> {
    if label.is_empty() {
        return None;
    }
    let slash = chip_id.find('/')?;
    if slash == 0 || chip_id.rfind('/') != Some(slash) {
        return None;
    }
    let ns_part = &chip_id[..slash];
    let account = &chip_id[slash + 1..];
    if account.is_empty() {
        return None;
    }
    let namespace_id: u64 = ns_part.parse().ok()?;
    if namespace_id > 9_007_199_254_740_991 || ns_part != namespace_id.to_string() {
        return None;
    }
    let encoded_account = encode_uri_component(account);
    Some(format!(
        "[@{}](somfp://user/{namespace_id}/{encoded_account})",
        escape_label(label)
    ))
}

fn parse_entity_at(content: &str, start: usize) -> Option<(ComposerSegment, usize)> {
    let bytes = content.as_bytes();
    if start + 2 > bytes.len() || bytes[start] != b'[' || bytes[start + 1] != b'@' {
        return None;
    }
    let (label, label_end) = read_label(content, start + 2)?;
    if label.is_empty() {
        return None;
    }
    if label_end + 1 >= bytes.len() || bytes[label_end + 1] != b'(' {
        return None;
    }
    let uri_start = label_end + 2;
    let rel_close = content[uri_start..].find(')')?;
    let close_paren = uri_start + rel_close;
    let uri_text = &content[uri_start..close_paren];

    if uri_text == "somfp://audience/all" {
        return Some((
            ComposerSegment::Mention {
                id: COMPOSER_ALL_MENTION_ID.to_owned(),
                label,
            },
            close_paren + 1,
        ));
    }

    let rest = uri_text.strip_prefix("somfp://user/")?;
    if rest.contains('?') || rest.contains('#') {
        return None;
    }
    let slash = rest.find('/')?;
    if slash == 0 || rest.rfind('/') != Some(slash) {
        return None;
    }
    let ns_part = &rest[..slash];
    let encoded_account = &rest[slash + 1..];
    if encoded_account.is_empty() {
        return None;
    }
    let namespace_id: u64 = ns_part.parse().ok()?;
    if namespace_id > 9_007_199_254_740_991 || ns_part != namespace_id.to_string() {
        return None;
    }
    let account = decode_uri_component(encoded_account)?;
    if account.is_empty()
        || account.contains('/')
        || encode_uri_component(&account) != encoded_account
    {
        return None;
    }
    Some((
        ComposerSegment::Mention {
            id: format!("{namespace_id}/{account}"),
            label,
        },
        close_paren + 1,
    ))
}

fn read_label(content: &str, start: usize) -> Option<(String, usize)> {
    let bytes = content.as_bytes();
    let mut label = String::new();
    let mut i = start;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            if i + 1 < bytes.len() {
                let next = bytes[i + 1];
                if next == b'\\' || next == b'[' || next == b']' {
                    label.push(next as char);
                    i += 2;
                    continue;
                }
            }
            label.push('\\');
            i += 1;
            continue;
        }
        if bytes[i] == b']' {
            return Some((label, i));
        }
        let ch = content[i..].chars().next()?;
        label.push(ch);
        i += ch.len_utf8();
    }
    None
}

fn escape_label(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    for ch in label.chars() {
        if matches!(ch, '\\' | '[' | ']') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// Match ECMAScript `encodeURIComponent`: unreserved `A-Za-z0-9 - _ . ! ~ * ' ( )`, uppercase hex.
fn encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric()
            || matches!(
                *byte,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            )
        {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn decode_uri_component(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut raw = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            raw.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            raw.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(raw).ok()
}

/// Port of `shared/message-preview.ts` `deriveMessagePreviewPresentation` with entity display conversion.
pub fn derive_composer_quote_preview(
    content_type: &str,
    content: &str,
) -> MessagePreviewPresentation {
    let parsed_object = serde_json::from_str::<Value>(content)
        .ok()
        .and_then(|v| v.as_object().cloned());

    match content_type {
        "IMAGE" => MessagePreviewPresentation {
            kind: "photo".into(),
            text: None,
            count: None,
        },
        "VIDEO" => MessagePreviewPresentation {
            kind: "video".into(),
            text: None,
            count: None,
        },
        "FILE" => MessagePreviewPresentation {
            kind: "file".into(),
            text: None,
            count: None,
        },
        "AUDIO" => MessagePreviewPresentation {
            kind: "voice".into(),
            text: None,
            count: None,
        },
        "GALLERY" => {
            let count = parsed_object
                .as_ref()
                .and_then(|obj| obj.get("items"))
                .and_then(Value::as_array)
                .map(Vec::len)
                .filter(|len| *len > 0);
            MessagePreviewPresentation {
                kind: "file-set".into(),
                text: None,
                count,
            }
        }
        "CONTACT_CARD" => {
            let text = parsed_object
                .as_ref()
                .and_then(|obj| obj.get("displayName"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_utf16(s, MESSAGE_PREVIEW_MAX_UTF16_UNITS));
            MessagePreviewPresentation {
                kind: "contact".into(),
                text,
                count: None,
            }
        }
        "FORWARD" => {
            let text = parsed_object
                .as_ref()
                .and_then(|obj| obj.get("summaryLines"))
                .and_then(Value::as_array)
                .and_then(|lines| lines.iter().find_map(Value::as_str))
                .map(collapse_whitespace)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_utf16(&s, MESSAGE_PREVIEW_MAX_UTF16_UNITS));
            MessagePreviewPresentation {
                kind: "history".into(),
                text,
                count: None,
            }
        }
        "SYSTEM" => {
            let kind = match parse_call_ended_outcome(content) {
                None => "system",
                Some("missed") => "call-missed",
                Some("failed") => "call-failed",
                Some("unreachable") => "call-unreachable",
                Some("declined") => "call-declined",
                Some("cancelled") => "call-cancelled",
                Some(_) => "call",
            };
            MessagePreviewPresentation {
                kind: kind.into(),
                text: None,
                count: None,
            }
        }
        _ => MessagePreviewPresentation {
            kind: "text".into(),
            text: Some(derive_plain_text_preview(content_type, content)),
            count: None,
        },
    }
}

fn derive_plain_text_preview(content_type: &str, content: &str) -> String {
    match content_type {
        "PURE_TEXT" => {
            let raw = serde_json::from_str::<Value>(content)
                .ok()
                .and_then(|v| v.as_object()?.get("text")?.as_str().map(str::to_owned))
                .unwrap_or_default();
            let display = composer_canonical_to_display_text(&raw);
            truncate_utf16(&collapse_whitespace(&display), MESSAGE_PREVIEW_MAX_UTF16_UNITS)
        }
        "LINK" => {
            if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(content) {
                let candidate = non_empty_trimmed(map.get("title"))
                    .or_else(|| non_empty_trimmed(map.get("description")))
                    .or_else(|| map.get("url").and_then(Value::as_str))
                    .unwrap_or(content);
                truncate_utf16(&collapse_whitespace(candidate), MESSAGE_PREVIEW_MAX_UTF16_UNITS)
            } else {
                truncate_utf16(content, MESSAGE_PREVIEW_MAX_UTF16_UNITS)
            }
        }
        _ => truncate_utf16(content, MESSAGE_PREVIEW_MAX_UTF16_UNITS),
    }
}

fn non_empty_trimmed(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str).filter(|s| !s.trim().is_empty())
}

fn collapse_whitespace(input: &str) -> String {
    let mut out = String::new();
    for token in input.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(token);
    }
    out
}

/// Match JavaScript `String.prototype.slice(0, max)` UTF-16 code unit slicing without splitting pairs.
fn truncate_utf16(input: &str, max_units: usize) -> String {
    let mut units = 0;
    let mut end = 0;
    for ch in input.chars() {
        let len = ch.len_utf16();
        if units + len > max_units {
            break;
        }
        units += len;
        end += ch.len_utf8();
    }
    input[..end].to_owned()
}

/// Match `shared/call-ended-content.ts` `parseCallEndedContent` validation rules.
fn parse_call_ended_outcome(content: &str) -> Option<&'static str> {
    let Value::Object(map) = serde_json::from_str::<Value>(content).ok()? else {
        return None;
    };
    const ALLOWED_KEYS: &[&str] = &[
        "type",
        "callId",
        "caller",
        "callee",
        "mediaType",
        "outcome",
        "initiatedAt",
        "connectedAt",
        "endedAt",
    ];
    if map.keys().any(|k| !ALLOWED_KEYS.contains(&k.as_str())) {
        return None;
    }
    if map.get("type")?.as_str()? != "CALL_ENDED" {
        return None;
    }
    let call_id = map.get("callId")?.as_str()?;
    if call_id.is_empty() {
        return None;
    }
    if !is_valid_call_participant(map.get("caller")?)
        || !is_valid_call_participant(map.get("callee")?)
    {
        return None;
    }
    let media_type = map.get("mediaType")?.as_str()?;
    if !matches!(media_type, "AUDIO" | "VIDEO") {
        return None;
    }
    let outcome = match map.get("outcome")?.as_str()? {
        "completed" => "completed",
        "cancelled" => "cancelled",
        "declined" => "declined",
        "missed" => "missed",
        "failed" => "failed",
        "unreachable" => "unreachable",
        _ => return None,
    };
    let initiated_at = non_negative_safe_int(map.get("initiatedAt")?)?;
    let ended_at = non_negative_safe_int(map.get("endedAt")?)?;
    if initiated_at > ended_at {
        return None;
    }
    let connected_at = match map.get("connectedAt") {
        None => None,
        Some(v) => {
            let ts = non_negative_safe_int(v)?;
            if ts < initiated_at || ts > ended_at {
                return None;
            }
            Some(ts)
        }
    };
    if outcome == "completed" && connected_at.is_none() {
        return None;
    }
    if !matches!(outcome, "completed" | "failed") && connected_at.is_some() {
        return None;
    }
    Some(outcome)
}

fn is_valid_call_participant(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    let Some(account) = obj.get("account").and_then(Value::as_str) else {
        return false;
    };
    if account.trim().is_empty() || account == "$system" {
        return false;
    }
    let Some(_pub_ns) = obj.get("publisherNamespaceId").and_then(non_negative_safe_int) else {
        return false;
    };
    let Some(_prof_ns) = obj.get("profileNamespaceId").and_then(non_negative_safe_int) else {
        return false;
    };
    let Some(rev) = obj.get("profileRev").and_then(non_negative_safe_int) else {
        return false;
    };
    rev == 0
}

fn non_negative_safe_int(value: &Value) -> Option<i64> {
    let n = value.as_i64()?;
    if (0..=9_007_199_254_740_991).contains(&n) {
        Some(n)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FixtureFile {
        policy: ComposerPolicy,
        segment_round_trips: Vec<SegmentRoundTrip>,
        malformed_canonical_to_text: Vec<String>,
        previews: Vec<PreviewCase>,
        voice_decisions: Vec<VoiceDecisionCase>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SegmentRoundTrip {
        name: String,
        segments: Vec<ComposerSegment>,
        canonical: String,
        display: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct PreviewCase {
        name: String,
        content_type: String,
        content: String,
        expected: MessagePreviewPresentation,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct VoiceDecisionCase {
        has_draft: bool,
        hold_threshold_ms: u64,
    }

    #[test]
    fn matches_shared_composer_fixtures() {
        let raw = include_str!("../../shared/fixtures/composer-session.json");
        let fixtures: FixtureFile = serde_json::from_str(raw).expect("parse composer fixtures");

        assert_eq!(COMPOSER_POLICY, fixtures.policy);
        for item in &fixtures.voice_decisions {
            assert_eq!(
                voice_hold_threshold_ms(item.has_draft),
                item.hold_threshold_ms
            );
        }

        for case in &fixtures.segment_round_trips {
            assert_eq!(
                serialize_composer_segments(&case.segments),
                case.canonical,
                "serialize failed for {}",
                case.name
            );
            assert_eq!(
                parse_composer_segments(&case.canonical),
                case.segments,
                "parse failed for {}",
                case.name
            );
            assert_eq!(
                composer_canonical_to_display_text(&case.canonical),
                case.display,
                "display failed for {}",
                case.name
            );
        }

        for malformed in &fixtures.malformed_canonical_to_text {
            assert_eq!(
                parse_composer_segments(malformed),
                vec![ComposerSegment::Text {
                    text: malformed.clone()
                }],
                "malformed should degrade to text: {malformed}"
            );
        }

        for case in &fixtures.previews {
            assert_eq!(
                derive_composer_quote_preview(&case.content_type, &case.content),
                case.expected,
                "preview failed for {}",
                case.name
            );
        }
    }

    #[test]
    fn trims_surrounding_whitespace_preserving_boundary_mentions() {
        let input = vec![
            ComposerSegment::Text {
                text: "  \n ".into(),
            },
            ComposerSegment::Mention {
                id: "0/alice".into(),
                label: "Alice".into(),
            },
            ComposerSegment::Text {
                text: "  hi  ".into(),
            },
        ];
        assert_eq!(
            trim_composer_segments(&input),
            vec![
                ComposerSegment::Mention {
                    id: "0/alice".into(),
                    label: "Alice".into(),
                },
                ComposerSegment::Text {
                    text: "  hi".into(),
                },
            ]
        );
        assert!(trim_composer_segments(&[ComposerSegment::Text {
            text: "  \t\n ".into()
        }])
        .is_empty());
    }
}
