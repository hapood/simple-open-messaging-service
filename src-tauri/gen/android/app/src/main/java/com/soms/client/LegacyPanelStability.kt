package com.soms.client

/** Classifies measured legacy geometry; never predicts an OS animation destination. */
internal class LegacyPanelStability(
    private val schedule: (Long, () -> Unit) -> (() -> Unit),
    private val settled: () -> Unit,
) {
    private var key: Any? = null
    private var generation = 0L
    private var cancel: (() -> Unit)? = null
    private var disposed = false
    private var phase = "settled"

    fun observe(value: Any): String {
        if (disposed) return phase
        if (key == value) return phase
        cancel?.invoke()
        key = value
        phase = "animating"
        val captured = ++generation
        cancel = schedule(100L) {
            if (!disposed && captured == generation && phase == "animating") {
                cancel = null
                phase = "settled"
                settled()
            }
        }
        return phase
    }

    fun invalidate() {
        generation += 1
        cancel?.invoke()
        cancel = null
        key = null
        phase = "settled"
    }

    fun dispose() {
        invalidate()
        disposed = true
    }
}
