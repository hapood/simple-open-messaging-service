package com.soms.client

import androidx.annotation.Keep

/** JNI lease bridge between Kotlin NativeComposerController and the Rust ComposerSessionRuntime. */
@Keep
internal object RustComposerBridge {
    init {
        System.loadLibrary("soms_client_lib")
    }

    @Keep
    interface Callbacks {
        fun onAttach(payloadJson: String)
        fun onSessionEvent(eventJson: String)
        fun onPresentationPatch(payloadJson: String)
        fun onBounds(payloadJson: String)
        fun onHide(contextId: String)
        fun readLiveSegments(contextId: String): String?
    }

    external fun open(callbacks: Callbacks): Long
    external fun close(lease: Long, contextId: String, segmentsJson: String)
    external fun setDetectedLink(lease: Long, contextId: String, url: String)
    external fun openLinkCard(lease: Long, contextId: String, segmentsJson: String)
    external fun clearQuote(lease: Long, contextId: String)
    external fun activateQuote(lease: Long, contextId: String)
    external fun send(lease: Long, contextId: String, segmentsJson: String)
    external fun reportGeometry(lease: Long, contextId: String, heightCssPx: Int)
    external fun reportInteraction(lease: Long, contextId: String)
    external fun pickAttachment(lease: Long, contextId: String, source: String)
    external fun pickContact(lease: Long, contextId: String)
    external fun confirmPaste(lease: Long, contextId: String, filesJson: String)
    external fun voiceHoldThresholdMs(hasDraft: Boolean): Long
    external fun linkDebounceMs(): Long
}
