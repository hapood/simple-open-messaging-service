package com.soms.client

import android.content.Context
import android.content.res.Configuration
import android.graphics.Rect
import android.util.TypedValue
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.Button
import android.widget.ImageView
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.view.WindowInsetsCompat
import kotlin.math.roundToInt

/**
 * Thin native static-logo surface above WebView until Angular's AppLaunchOverlayComponent takes
 * over. Owns only palette adaptation, system-splash icon alignment, and a slow-load retry fallback.
 */
internal class LaunchOverlayView(context: Context, dark: Boolean) : ViewGroup(context) {
    internal val logo = ImageView(context).apply {
        scaleType = ImageView.ScaleType.FIT_CENTER
        contentDescription = null
    }
    internal val status = TextView(context).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        letterSpacing = 0.04f
        maxLines = 1
        visibility = GONE
    }
    internal val retry = Button(context).apply {
        setText(R.string.splash_retry)
        visibility = GONE
    }
    private var handoffBounds: Rect? = null
    private var bottomInset = 0

    init {
        isClickable = true
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_AUTO
        elevation = dp(16).toFloat()
        addView(logo)
        addView(status)
        addView(retry)
        applyPalette(dark)
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()

    fun applyPalette(dark: Boolean) {
        val palette = context.createConfigurationContext(Configuration(resources.configuration).apply {
            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
        })
        fun color(id: Int) = ContextCompat.getColor(palette, id)
        setBackgroundColor(color(R.color.splash_background))
        logo.setImageDrawable(ContextCompat.getDrawable(palette, R.drawable.splash_logo))
        status.setTextColor(color(R.color.splash_text_status))
    }

    /** Bounds are in this overlay's coordinates, not the content area's inset coordinates. */
    fun alignSystemIcon(bounds: Rect) {
        if (bounds.width() <= 0 || bounds.height() <= 0) return
        handoffBounds = Rect(bounds)
        requestLayout()
    }

    /** Activity restoration keeps an opaque native surface without replaying a splash logo. */
    fun showRecovery() {
        cancelAnimations()
        logo.visibility = INVISIBLE
        status.setText(R.string.splash_restoring_session)
        status.visibility = VISIBLE
    }

    /** Fallback when WebView fails to signal readiness within LAUNCH_TIMEOUT_MS. */
    fun showSlowRecovery(onRetry: () -> Unit) {
        status.setText(R.string.splash_recovery_slow)
        status.maxLines = Int.MAX_VALUE
        status.visibility = VISIBLE
        retry.visibility = VISIBLE
        retry.setOnClickListener {
            retry.isEnabled = false
            onRetry()
        }
        requestLayout()
    }

    fun prepareSystemHandoff() {
        logo.animate().cancel()
        logo.translationY = 0f
    }

    fun revealBrand() {
        // Brand motion and copy are owned by Angular's AppLaunchOverlayComponent.
    }

    fun cancelAnimations() {
        animate().cancel()
        logo.animate().cancel()
    }

    override fun onDetachedFromWindow() {
        cancelAnimations()
        super.onDetachedFromWindow()
    }

    override fun onApplyWindowInsets(insets: WindowInsets): WindowInsets {
        val bars: Insets = WindowInsetsCompat.toWindowInsetsCompat(insets, this)
            .getInsets(WindowInsetsCompat.Type.navigationBars() or WindowInsetsCompat.Type.tappableElement())
        bottomInset = bars.bottom
        return super.onApplyWindowInsets(insets)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val width = resolveSize(dp(320), widthMeasureSpec)
        val height = resolveSize(dp(320), heightMeasureSpec)
        setMeasuredDimension(width, height)
        logo.measure(
            MeasureSpec.makeMeasureSpec(handoffBounds?.width() ?: dp(288), MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(handoffBounds?.height() ?: dp(288), MeasureSpec.EXACTLY),
        )
        val textWidth = MeasureSpec.makeMeasureSpec((width - dp(48)).coerceAtLeast(0), MeasureSpec.AT_MOST)
        val textHeight = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        status.measure(textWidth, textHeight)
        retry.measure(textWidth, textHeight)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val x = handoffBounds?.left ?: ((width - logo.measuredWidth) / 2)
        val y = handoffBounds?.top ?: ((height - logo.measuredHeight) / 2)
        logo.layout(x, y, x + logo.measuredWidth, y + logo.measuredHeight)
        val statusLeft = if (layoutDirection == LAYOUT_DIRECTION_RTL) width - dp(24) - status.measuredWidth else dp(24)
        val retryHeight = if (retry.visibility == VISIBLE) retry.measuredHeight + dp(12) else 0
        val bottom = height - dp(28) - bottomInset
        val statusBottom = bottom - retryHeight
        status.layout(statusLeft, statusBottom - status.measuredHeight, statusLeft + status.measuredWidth, statusBottom)
        retry.layout(statusLeft, bottom - retry.measuredHeight, statusLeft + retry.measuredWidth, bottom)
    }
}
