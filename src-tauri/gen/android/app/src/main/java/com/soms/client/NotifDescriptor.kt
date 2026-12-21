package com.soms.client

/** Android presentation model assembled from the native thread-feed result. */
data class NotifMessage(
    val seq: Int,
    val senderId: Int,
    val senderName: String,
    val text: String,
    val timestamp: Long,
    val senderKey: String = senderId.toString(),
    val avatar: ByteArray? = null,
)

data class NotifDescriptor(
    val tag: String,
    val loginSessionId: String,
    /** Explicit Rust operation; a zero badge count is still a show while syncing. */
    val remove: Boolean,
    val title: String,
    val body: String,
    val publicBody: String,
    /** Unread count represented by this notification, independent of dismissal. */
    val count: Int,
    /** Rust decides whether this update may alert. */
    val silent: Boolean?,
    val messages: List<NotifMessage>,
    val target: String,
    /** Explicit Rust message refresh ceiling; absent on requests and removals. */
    val latestSeq: Int?,
)
