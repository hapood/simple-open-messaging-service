use super::{NotificationThread, NotificationTarget};

#[derive(Clone, Copy)]
pub(crate) struct NotificationCopy<'a> {
    pub(crate) private_body: &'a str,
    count_one: &'a str,
    count_many: &'a str,
    syncing: &'a str,
    language: &'a str,
}

impl NotificationCopy<'_> {
    fn count_prefix(self, count: i64) -> String {
        let unit = if count == 1 { self.count_one } else { self.count_many };
        format!("{count}{unit}")
    }
}

pub(crate) fn localized_copy(language: &str) -> NotificationCopy<'static> {
    if language.to_ascii_lowercase().starts_with("zh") {
        NotificationCopy {
            private_body: "新消息",
            count_one: " 条未读",
            count_many: " 条未读",
            syncing: "同步中…", language: "zh",
        }
    } else {
        NotificationCopy {
            private_body: "New message",
            count_one: " unread",
            count_many: " unread",
            syncing: "Syncing…", language: "en",
        }
    }
}

pub(crate) fn localized_presentation(value: &serde_json::Value, language: &str) -> String {
    let zh = language.starts_with("zh");
    let kind = value["kind"].as_str().unwrap_or("system");
    if kind == "text" { return value["text"].as_str().unwrap_or_default().to_owned(); }
    if kind == "file-set" {
        let count = value["count"].as_u64().unwrap_or(0);
        return if zh { format!("[{count} 个文件]") } else { format!("[{count} files]") };
    }
    let (en, cn) = match kind {
        "photo" => ("Photo", "图片"), "video" => ("Video", "视频"),
        "file" => ("File", "文件"), "voice" => ("Voice message", "语音"),
        "contact" => ("Contact", "联系人"), "history" => ("Forwarded messages", "聊天记录"),
        "call" => ("Call", "通话"), "call-missed" => ("Missed call", "未接来电"),
        "call-failed" => ("Call failed", "通话失败"), "call-unreachable" => ("Unreachable", "无法接通"),
        "call-declined" => ("Call declined", "通话被拒绝"), "call-cancelled" => ("Call cancelled", "通话已取消"),
        _ => ("System message", "系统消息"),
    };
    format!("[{}]", if zh { cn } else { en })
}

/// Platform-neutral content assembled from Rust's unread projection.
/// OS adapters render these values rather than interpreting message events.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotificationMessage {
    pub(crate) seq: i64,
    pub(crate) sender_name: String,
    pub(crate) sender_key: Option<String>,
    pub(crate) timestamp_ms: Option<i64>,
    pub(crate) text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotificationContent {
    pub(crate) target: NotificationTarget,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) latest_seq: Option<i32>,
    pub(crate) title: String,
    pub(crate) body: String,
    /// Generic lock-screen copy, independent of message and conversation metadata.
    pub(crate) public_body: String,
    pub(crate) count: i64,
    pub(crate) silent: bool,
    /// The card image, resolved at conversation level. Visibility follows the identity
    /// the card already shows: a P2P card's title IS the peer's name, so the peer's
    /// image shares the title's visibility (private preview keeps it); a group card's
    /// image is the latest sender's, accompanying the sender-name prefix, so private
    /// preview strips it together with the name.
    pub(crate) avatar_index: Option<u64>,
    pub(crate) messages: Vec<NotificationMessage>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "operation", content = "notification", rename_all = "camelCase")]
pub(crate) enum NotificationCommand {
    Remove { target: NotificationTarget },
    /// Upsert the card identified by its typed target; never append a duplicate card.
    Show(NotificationContent),
}

/// Observations supplied by the host, not a second notification policy.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct PresentationFacts {
    pub(crate) visible: bool,
    pub(crate) focused: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Focus {
    Unknown,
    None,
    Thread(i32),
}

impl NotificationCommand {
    pub(crate) fn is_message_show(&self) -> bool {
        matches!(self, Self::Show(content) if matches!(content.target, NotificationTarget::Thread { .. }))
    }

    /// Unanswered queries must neither publish a message nor erase existing cards.
    pub(crate) fn with_focus(self, focus: Focus) -> Option<Self> {
        if self.is_message_show() {
            match focus {
                Focus::Unknown => return None,
                Focus::Thread(id) => {
                    let target = NotificationTarget::from(id);
                    if matches!(&self, Self::Show(content) if content.target == target) {
                        return Some(Self::Remove { target });
                    }
                }
                Focus::None => {}
            }
        }
        Some(self)
    }
}

/// Shared presentation policy. A disabled notification or an empty unread projection
/// removes the existing card instead of leaving stale content in the OS notification center.
pub(crate) fn command(
    thread: &NotificationThread,
    preferences: &super::super::preferences::NotificationPreferences,
    copy: NotificationCopy<'_>,
) -> NotificationCommand {
    if !preferences.enabled || thread.unread_count == 0
        || (thread.message_end_seq > 0 && thread.last_read_seq >= thread.message_end_seq) {
        return NotificationCommand::Remove { target: thread.thread_id.into() };
    }
    let mut notification = content(thread, preferences.private_preview, copy);
    notification.silent |= !preferences.sound;
    NotificationCommand::Show(notification)
}

fn content(
    thread: &NotificationThread,
    private_preview: bool,
    copy: NotificationCopy<'_>,
) -> NotificationContent {
    // Only the highest unread sequence is presentation content, including avatar metadata.
    let selected = if private_preview || thread.unread_count == -1 {
        None
    } else {
        thread.previews.iter()
            .max_by_key(|preview| preview["seq"].as_i64())
            .filter(|preview| preview["status"] == "LIVE" && preview["presentation"].is_object()
                && (preview["presentation"]["kind"] != "text"
                    || preview["presentation"]["text"].as_str().is_some_and(|text| !text.trim().is_empty())))
    };
    let messages: Vec<NotificationMessage> = selected.into_iter()
            .map(|preview| {
                let text = localized_presentation(&preview["presentation"], copy.language);
                NotificationMessage {
                    seq: preview["seq"].as_i64().unwrap_or_default(),
                    sender_name: if preview["presentation"]["kind"] == "system" { String::new() } else { preview["senderName"].as_str().unwrap_or_default().to_owned() },
                    sender_key: match (preview["sender"]["account"].as_str(), preview["sender"]["domain"].as_str()) {
                        (Some(account), Some(domain)) => Some(format!("{account}@{domain}")),
                        _ => None,
                    },
                    timestamp_ms: preview["timestamp"].as_i64(),
                    text: text.to_owned(),
                }
            }).collect();
    // Card image at conversation level: a group's image is the selected sender's
    // (same visibility as the name); a P2P card's image is the peer's — keyed off the
    // highest unread preview whatever its status, because the sender is always the
    // peer and the title already carries the peer's name. A syncing thread has no
    // unread projection, so no image is presentation content.
    let avatar_index = if thread.unread_count == -1 {
        None
    } else if thread.is_group {
        selected.and_then(|preview| preview["avatarIndex"].as_u64())
    } else {
        thread.previews.iter()
            .max_by_key(|preview| preview["seq"].as_i64())
            .and_then(|preview| preview["avatarIndex"].as_u64())
    };
    NotificationContent {
        target: thread.thread_id.into(),
        latest_seq: Some(thread.message_end_seq),
        title: thread.title.clone(),
        body: {
            let mut body = String::new();
            if let Some(message) = messages.last() {
                if thread.is_group && !message.sender_name.trim().is_empty() {
                    body.push_str(&message.sender_name);
                    body.push_str(": ");
                }
                body.push_str(&message.text);
            } else {
                body.push_str(&if thread.unread_count == -1 { copy.syncing.to_owned() } else if private_preview { copy.private_body.to_owned() } else { copy.count_prefix(thread.unread_count) });
            }
            body
        },
        public_body: copy.private_body.to_owned(),
        avatar_index,
        messages,
        count: thread.unread_count.max(0),
        silent: thread.muted || thread.unread_count == -1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn thread() -> NotificationThread {
        NotificationThread { thread_id: 7, thread_feed_id: 9, message_end_seq: 42,
            unread_count: 3, last_read_seq: 2, muted: false, title: "Group".into(),
            is_group: true, previews: vec![json!({"seq":3,"status":"LIVE",
                "senderName":"Alice","avatarIndex":4,
                "presentation":{"kind":"text","text":"[Photo]"}})] }
    }

    #[test]
    fn card_image_visibility_follows_the_identity_the_card_shows() {
        // A P2P card's title is the peer's name, so the peer's image shares the
        // title's visibility: private preview keeps it (the name is already shown).
        let mut peer = thread();
        peer.is_group = false;
        assert_eq!(content(&peer, true, localized_copy("en")).avatar_index, Some(4));
        assert_eq!(content(&peer, false, localized_copy("en")).avatar_index, Some(4));
        // A group card's image is the sender's, so private preview strips it together
        // with the sender-name prefix; normal mode keeps it.
        assert_eq!(content(&thread(), true, localized_copy("en")).avatar_index, None);
        assert_eq!(content(&thread(), false, localized_copy("en")).avatar_index, Some(4));
        // Syncing threads expose no preview and no image.
        let mut syncing = thread();
        syncing.unread_count = -1;
        assert_eq!(content(&syncing, false, localized_copy("en")).avatar_index, None);
    }
    #[test]
    fn focus_only_filters_message_shows() {
        let mut message = content(&thread(), false, localized_copy("en"));
        let show = NotificationCommand::Show(message.clone());
        let clear = NotificationCommand::Remove { target: message.target };
        assert_eq!(show.clone().with_focus(Focus::Thread(7)), Some(clear.clone()));
        assert_eq!(show.clone().with_focus(Focus::Thread(8)), Some(show.clone()));
        assert_eq!(show.clone().with_focus(Focus::None), Some(show.clone()));
        assert_eq!(show.with_focus(Focus::Unknown), None);
        assert_eq!(clear.clone().with_focus(Focus::Unknown), Some(clear));
        for target in [NotificationTarget::FriendRequests {}, NotificationTarget::GroupJoinRequests { thread_id: 7 }] {
            message.target = target;
            let request = NotificationCommand::Show(message.clone());
            assert_eq!(request.clone().with_focus(Focus::Unknown), Some(request.clone()));
            assert_eq!(request.clone().with_focus(Focus::Thread(7)), Some(request));
        }
    }
    #[test]
    fn literal_marker_and_group_sender_are_preserved() {
        let mut thread = thread();
        assert_eq!(content(&thread, false, localized_copy("en")).body, "Alice: [Photo]");
        thread.is_group = false;
        assert_eq!(content(&thread, false, localized_copy("en")).body, "[Photo]");
    }
    #[test]
    fn invalid_latest_never_falls_back() {
        for status in ["USER_RETRACTION", "MODERATION_REMOVAL", "UNKNOWN", "LIVE"] {
            let mut thread = thread();
            thread.previews.push(json!({"seq":8,"status":status}));
            let result = content(&thread, false, localized_copy("en"));
            assert_eq!(result.body, "3 unread");
            assert!(result.messages.is_empty());
            assert_eq!(content(&thread, false, localized_copy("zh-CN")).body, "3 条未读");
        }
    }
    #[test]
    fn syncing_is_silent_and_never_a_negative_badge() {
        let mut thread = thread(); thread.unread_count = -1;
        let result = content(&thread, false, localized_copy("en"));
        assert_eq!(result.body, "Syncing…"); assert_eq!(result.count, 0);
        assert!(result.silent); assert!(result.messages.is_empty());
    }
    #[test]
    fn privacy_removes_all_message_metadata() {
        let result = content(&thread(), true, localized_copy("en"));
        assert_eq!(result.body, "New message"); assert!(result.messages.is_empty());
        assert_eq!(result.public_body, "New message");
    }
    #[test]
    fn structured_placeholders_are_localized() {
        for kind in ["photo","video","file","voice","contact","history","system","call",
            "call-missed","call-failed","call-unreachable","call-declined","call-cancelled"] {
            assert_ne!(localized_presentation(&json!({"kind":kind}), "en"),
                       localized_presentation(&json!({"kind":kind}), "zh"));
        }
        assert_eq!(localized_presentation(&json!({"kind":"file-set","count":12}), "en"), "[12 files]");
    }
}
