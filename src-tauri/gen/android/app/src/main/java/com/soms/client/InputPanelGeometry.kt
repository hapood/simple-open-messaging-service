package com.soms.client

/** Effective panel geometry in the WebView's CSS frame. Safe area is reserved separately. */
internal object InputPanelGeometry {
    data class Sample(
        val current: Int,
        val target: Int,
        val phase: String,
        val usesSystemAnimation: Boolean,
    )

    fun netCoverage(overlapCss: Int, reservedSafeCss: Int): Int =
        (overlapCss - reservedSafeCss).coerceAtLeast(0)

    fun select(
        systemCurrent: Int,
        systemTarget: Int?,
        systemPhase: String,
        replacementCurrent: Int?,
        handingToSystem: Boolean,
    ): Sample? {
        val current = replacementCurrent ?: systemCurrent
        if (replacementCurrent != null && !handingToSystem)
            return Sample(current, current, "settled", false)
        // Preparation has no endpoint yet. Keep the previous valid published observation.
        if ((systemPhase == "prepare" || systemPhase == "progress") && systemTarget == null) return null
        if ((systemPhase == "prepare" || systemPhase == "progress") && systemTarget != null)
            return Sample(current, systemTarget, "animating", true)
        return Sample(current, current, "settled", false)
    }
}
