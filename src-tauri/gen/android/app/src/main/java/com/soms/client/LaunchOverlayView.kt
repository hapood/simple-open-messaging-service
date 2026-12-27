package com.soms.client

import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.roundToInt

/** Static cover until the renderer is ready. A slow start offers retry without revealing WebView. */
internal class LaunchOverlayView(context: Context, dark: Boolean) : ScrollView(context) {
    internal val logo = ImageView(context).apply {
        scaleType = ImageView.ScaleType.FIT_CENTER
        contentDescription = null
    }
    internal val status = TextView(context).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        gravity = Gravity.CENTER
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
        visibility = GONE
    }
    internal val retry = Button(context).apply {
        setText(R.string.splash_retry)
        visibility = GONE
    }
    private val content = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        addView(logo, dp(96), dp(96))
        addView(status, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
            topMargin = dp(16)
        })
        addView(retry, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
            topMargin = dp(12)
        })
    }

    init {
        isClickable = true
        elevation = dp(16).toFloat()
        addView(content, MATCH_PARENT, WRAP_CONTENT)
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
        retry.backgroundTintList = ColorStateList.valueOf(color(R.color.splash_text))
        retry.setTextColor(color(R.color.splash_background))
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
        status.visibility = VISIBLE
        retry.visibility = VISIBLE
        retry.setOnClickListener {
            retry.isEnabled = false
            onRetry()
        }
    }

    fun prepareSystemHandoff() {
        logo.animate().cancel()
        logo.translationY = 0f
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
        val bars = WindowInsetsCompat.toWindowInsetsCompat(insets, this).getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or
                WindowInsetsCompat.Type.tappableElement(),
        )
        val side = maxOf(bars.left, bars.right) + dp(16)
        setPadding(side, bars.top, side, bars.bottom)
        return super.onApplyWindowInsets(insets)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        // Preserve the system logo's screen center. Move up only if wrapped text and retry
        // require it, then let ScrollView handle windows shorter than the entire stack.
        val stack = content.measuredHeight - content.paddingTop
        val centered = (measuredHeight - logo.measuredHeight) / 2 - paddingTop
        val available = measuredHeight - paddingTop - paddingBottom - stack - dp(8)
        val top = minOf(centered, available).coerceAtLeast(0)
        if (content.paddingTop != top) {
            content.setPadding(0, top, 0, 0)
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        }
    }
}
