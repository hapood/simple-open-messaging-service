package com.soms.client

import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView
import org.json.JSONObject
import kotlin.math.abs

/** In-activity call window. Voice is a 96dp card; video is the 120×160 hole the native surface fills. */
internal class CallInAppFloat(private val activity: MainActivity) {
    private val density = activity.resources.displayMetrics.density
    private var video = false
    private var edgeEnd = true
    private var dragOriginX = 0f
    private var dragOriginY = 0f
    private var dragStartRawX = 0f
    private var dragStartRawY = 0f
    private var dragged = false

    private val label = TextView(activity).apply {
        gravity = Gravity.CENTER
        textSize = 20f
        setTextColor(0xFFFFFFFF.toInt())
    }
    private val hangup = TextView(activity).apply {
        text = "×"
        gravity = Gravity.CENTER
        textSize = 18f
        setTextColor(0xFFFFFFFF.toInt())
        background = circle(0xFFC62828.toInt())
        setOnClickListener {
            val sid = CallController.callSid ?: return@setOnClickListener
            if (sid.isNotEmpty()) CallController.end(sid, "completed")
        }
    }
    private val root = FrameLayout(activity).apply {
        visibility = View.GONE
        setOnTouchListener { view, event -> onDrag(view, event) }
    }

    fun show(video: Boolean) {
        this.video = video
        ensureAttached()
        val width = dp(if (video) 120 else 96)
        val height = dp(if (video) 160 else 96)
        root.layoutParams = params(width, height)
        root.background = if (video) null else circle(0xFF292B31.toInt())
        label.text = CallController.peerName.take(1).ifEmpty { "?" }
        label.visibility = if (video) View.GONE else View.VISIBLE
        hangup.visibility = if (video) View.GONE else View.VISIBLE
        root.visibility = View.VISIBLE
        root.post { reportVideoHole() }
    }

    fun hide() {
        root.visibility = View.GONE
        if (video) CallController.setVideoRect(null, null)
    }

    private fun ensureAttached() {
        if (root.parent != null) return
        val decor = activity.window.decorView as android.view.ViewGroup
        root.addView(label, FrameLayout.LayoutParams(dp(64), dp(64), Gravity.CENTER))
        root.addView(hangup, FrameLayout.LayoutParams(dp(32), dp(32), Gravity.END or Gravity.BOTTOM).apply {
            marginEnd = dp(8)
            bottomMargin = dp(8)
        })
        decor.addView(root)
    }

    private fun params(width: Int, height: Int): FrameLayout.LayoutParams {
        val bottom = dp(88)
        return FrameLayout.LayoutParams(width, height, Gravity.BOTTOM or if (edgeEnd) Gravity.END else Gravity.START).apply {
            marginEnd = if (edgeEnd) dp(16) else 0
            marginStart = if (edgeEnd) 0 else dp(16)
            bottomMargin = bottom
        }
    }

    // TODO: Render and constrain the native Android float against effective input-panel/composer
    // geometry. Rust must own shared avoidance policy; this adapter executes bounds and reports drag
    // facts. Do not duplicate browser/desktop positioning policy or permit dragging into the keyboard.
    private fun onDrag(view: View, event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val hangupBounds = Rect()
                hangup.getGlobalVisibleRect(hangupBounds)
                if (hangupBounds.contains(event.rawX.toInt(), event.rawY.toInt())) return false
                dragOriginX = view.translationX
                dragOriginY = view.translationY
                dragStartRawX = event.rawX
                dragStartRawY = event.rawY
                dragged = false
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = event.rawX - dragStartRawX
                val dy = event.rawY - dragStartRawY
                if (abs(dx) > dp(4) || abs(dy) > dp(4)) dragged = true
                view.translationX = dragOriginX + dx
                view.translationY = dragOriginY + dy
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                val center = view.x + view.width / 2f
                edgeEnd = center >= activity.resources.displayMetrics.widthPixels / 2f
                view.translationX = 0f
                view.translationY = 0f
                view.layoutParams = params(view.width, view.height)
                view.requestLayout()
                if (!dragged) SomsBridge.eval("window.__SOMS_CALL_FLOAT__ && window.__SOMS_CALL_FLOAT__('restore');")
                else view.post { reportVideoHole() }
                return true
            }
        }
        return false
    }

    private fun reportVideoHole() {
        if (!video || root.visibility != View.VISIBLE || root.width == 0) return
        val location = IntArray(2)
        root.getLocationOnScreen(location)
        val rect = JSONObject()
            .put("x", location[0] / density)
            .put("y", location[1] / density)
            .put("w", root.width / density)
            .put("h", root.height / density)
        CallController.setVideoRect(rect.toString(), null)
    }

    private fun dp(value: Int): Int = (value * density).toInt()

    private fun circle(color: Int) = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(color)
    }
}
