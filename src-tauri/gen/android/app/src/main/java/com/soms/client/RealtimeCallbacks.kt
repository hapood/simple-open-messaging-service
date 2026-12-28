package com.soms.client

import androidx.annotation.Keep

/** Commands from Rust to OS facilities. Every queued command carries its Rust worker generation.
 * The service's owner handle stays stable when Rust replaces an account/cache worker. */
@Keep
interface RealtimeCallbacks {
    fun onCallFrame(generation: Long, envelopeJson: String)
    fun onForceLogout(generation: Long, envelopeJson: String)
    fun onOriginActive(generation: Long, origin: String, mode: String)
    fun onIdentity(generation: Long, userId: Int, sessionId: Long)
    fun onIncomingCall(generation: Long, dataJson: String)
}
