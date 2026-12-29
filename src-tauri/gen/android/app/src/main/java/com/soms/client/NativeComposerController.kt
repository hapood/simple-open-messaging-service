package com.soms.client

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.animation.PathInterpolator
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.BaseAdapter
import android.widget.Chronometer
import android.widget.FrameLayout
import android.widget.GridView
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.widget.ListPopupWindow
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

internal fun composerUuid(value: Any?): String? {
    if (value !is String || value.length != 36) return null
    return value.takeIf { runCatching { UUID.fromString(it).toString().equals(it, true) }.getOrDefault(false) }
}

/** MIME families accepted from clipboard/IME content commits. Android 12 rejects a leading wildcard. */
internal val COMPOSER_RECEIVE_MIME_TYPES = arrayOf(
    "application/*",
    "audio/*",
    "image/*",
    "text/*",
    "video/*",
)

private const val COMPOSER_ALL_MENTION_ID = "somfp:audience:all"

/**
 * Activity-owned Material floating composer presenter.
 *
 * All business rules, draft persistence, quote resolution, and link-card state live in the
 * shared Rust ComposerSessionRuntime via [RustComposerBridge]. Typing, deletion, and cursor
 * movement remain strictly local to [MentionEditText] with zero per-keystroke JNI or WebView traffic.
 */
class NativeComposerController(
    private val activity: MainActivity,
) {
    private val density = activity.resources.displayMetrics.density
    private fun dp(value: Int) = Math.round(value * density)
    private val enterInterpolator = PathInterpolator(0.2f, 0f, 0f, 1f)
    private val fadeInterpolator = PathInterpolator(0.2f, 0f, 0f, 1f)
    private val isDark =
        activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
            Configuration.UI_MODE_NIGHT_YES
    private var darkTheme = isDark
    private var surface = Color.WHITE
    private val brand get() = if (darkTheme) Color.rgb(228, 230, 232) else Color.rgb(37, 40, 44)
    private val primary get() = if (darkTheme) Color.rgb(79, 127, 203) else Color.rgb(53, 104, 184)
    private var onSurface = Color.rgb(38, 44, 47)
    private var secondary = Color.rgb(84, 94, 99)
    private var hintColor = Color.rgb(121, 130, 135)

    private val root = object : LinearLayout(activity) {
        override fun dispatchKeyEventPreIme(event: android.view.KeyEvent): Boolean {
            if (event.keyCode == android.view.KeyEvent.KEYCODE_BACK && attachmentMenuOpen) {
                if (event.action == android.view.KeyEvent.ACTION_UP && !event.isCanceled) {
                    closeAttachmentMenu()
                }
                return true
            }
            return super.dispatchKeyEventPreIme(event)
        }

        override fun dispatchTouchEvent(event: MotionEvent): Boolean =
            !isEnabled || super.dispatchTouchEvent(event)
    }.apply {
        orientation = LinearLayout.VERTICAL
        visibility = View.GONE
        clipChildren = false
        setPadding(dp(12), dp(8), dp(12), dp(8))
    }
    private val row = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.BOTTOM
        clipChildren = false
    }
    private val attachSlot = FrameLayout(activity).apply {
        contentDescription = activity.getString(R.string.composer_attach)
        isClickable = true
        isFocusable = false
        isFocusableInTouchMode = false
        clipChildren = false
        clipToPadding = false
    }
    private val attach = iconButton(
        R.drawable.ic_composer_attach,
        activity.getString(R.string.composer_attach),
    ).apply {
        clipToOutline = true
        applySoftShadow(20, 2.5f)
        isClickable = false
        isFocusable = false
        setPadding(dp(9), dp(9), dp(9), dp(9))
    }
    private val linkAction = iconButton(
        R.drawable.ic_composer_link,
        activity.getString(R.string.composer_link_card),
    ).apply {
        visibility = View.GONE
        setOnClickListener {
            if (!isInteractiveContext(contextId)) return@setOnClickListener
            RustComposerBridge.openLinkCard(composerLease, contextId, buildSegmentsJson())
        }
    }
    private val input = MentionEditText(activity).apply {
        hint = "Message"
        textSize = 16f
        maxLines = COMPOSER_MAX_LINES
        minLines = 1
        minHeight = dp(48)
        gravity = Gravity.CENTER_VERTICAL
        includeFontPadding = false
        setTextColor(onSurface)
        setHintTextColor(hintColor)
        setPadding(dp(14), dp(11), dp(48), dp(11))
        background = null
        inputType = InputType.TYPE_CLASS_TEXT or
            InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or
            InputType.TYPE_TEXT_FLAG_MULTI_LINE
        imeOptions = EditorInfo.IME_FLAG_NO_ENTER_ACTION
        isVerticalScrollBarEnabled = false
        overScrollMode = View.OVER_SCROLL_NEVER
        setHorizontallyScrolling(false)
        setSingleLine(false)
    }

    init {
        ViewCompat.setOnReceiveContentListener(input, COMPOSER_RECEIVE_MIME_TYPES) { _, payload ->
            val split = payload.partition { item -> item.uri != null }
            val uriContent = split.first
            val remaining = split.second
            val uris = uriContent?.clip?.let { clip ->
                (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
            }.orEmpty()
            if (uris.isNotEmpty()) acceptPastedFiles(uris)
            remaining
        }
    }

    private val quoteAccent = View(activity)
    private val quoteText = TextView(activity).apply {
        textSize = 12f
        setTextColor(secondary)
        includeFontPadding = false
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
        gravity = Gravity.CENTER_VERTICAL
        isClickable = true
        isFocusable = true
        background = transparentRipple(8)
    }
    private val quoteClose = TextView(activity).apply {
        text = "×"
        textSize = 22f
        setTextColor(secondary)
        includeFontPadding = false
        gravity = Gravity.CENTER
        contentDescription = activity.getString(R.string.composer_cancel_quote)
        isClickable = true
        isFocusable = true
        background = transparentRipple(16)
    }
    private val quoteBar = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        visibility = View.GONE
        setPadding(dp(8), dp(2), dp(2), dp(2))
        addView(
            quoteAccent.apply { setBackgroundColor(primary) },
            LinearLayout.LayoutParams(dp(3), ViewGroup.LayoutParams.MATCH_PARENT).apply {
                rightMargin = dp(8)
            },
        )
        addView(
            quoteText,
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f),
        )
        addView(quoteClose, LinearLayout.LayoutParams(dp(32), dp(30)))
    }
    private val inputSurface = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        minimumHeight = dp(48)
        clipToOutline = true
        background = rounded(surface, 12)
        applySoftShadow(12, 2.5f)
    }
    private data class MentionCandidate(
        val kind: String,
        val id: String,
        val label: String,
        val avatar: Bitmap?,
        val fallbackText: String,
        val colorSeed: String,
    )
    private val mentionCandidates = mutableListOf<MentionCandidate>()
    private var mentionQueryStart = -1
    private var mentionRequestId = 0L
    private var latestMentionRequestId = 0L
    private var mentionsEnabled = false
    private var mentionAllLabel = ""
    @Volatile private var destroyed = false

    private val composerLease: Long = RustComposerBridge.open(object : RustComposerBridge.Callbacks {
        override fun onAttach(payloadJson: String) {
            if (destroyed) return
            val payload = runCatching { JSONObject(payloadJson) }.getOrNull() ?: return
            activity.runOnUiThread {
                if (!destroyed) handleSessionAttach(payload)
            }
        }

        override fun onSessionEvent(eventJson: String) {
            if (destroyed) return
            val event = runCatching { JSONObject(eventJson) }.getOrNull() ?: return
            activity.runOnUiThread {
                if (!destroyed) handleSessionEvent(event)
            }
        }

        override fun onPresentationPatch(payloadJson: String) {
            if (destroyed) return
            val payload = runCatching { JSONObject(payloadJson) }.getOrNull() ?: return
            activity.runOnUiThread {
                if (!destroyed) handlePresentationPatch(payload)
            }
        }

        override fun onBounds(payloadJson: String) {
            if (destroyed) return
            val payload = runCatching { JSONObject(payloadJson) }.getOrNull() ?: return
            activity.runOnUiThread {
                if (!destroyed) handleBounds(payload)
            }
        }

        override fun onHide(contextId: String) {
            if (destroyed) return
            activity.runOnUiThread {
                if (!destroyed) hide(contextId)
            }
        }

        override fun readLiveSegments(contextId: String): String? {
            if (destroyed) return null
            if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
                return if (!destroyed && this@NativeComposerController.contextId == contextId) {
                    buildSegmentsJson()
                } else {
                    null
                }
            }
            val result = AtomicReference<String?>(null)
            val latch = CountDownLatch(1)
            activity.runOnUiThread {
                try {
                    if (!destroyed && this@NativeComposerController.contextId == contextId) {
                        result.set(buildSegmentsJson())
                    }
                } finally {
                    latch.countDown()
                }
            }
            latch.await(250, TimeUnit.MILLISECONDS)
            return result.get()
        }
    })

    private val mentionLease = RustMentionBridge.open(object : RustMentionBridge.Callbacks {
        override fun onResults(contextId: String, requestId: Long, metadata: String, avatars: Array<ByteArray>) {
            if (destroyed) return
            val result = runCatching { JSONObject(metadata) }.getOrNull() ?: return
            val images = avatars.map { BitmapFactory.decodeByteArray(it, 0, it.size) }
            activity.runOnUiThread {
                if (destroyed || this@NativeComposerController.contextId != contextId ||
                    !RustRuntimeBridge.isLoginSessionCurrent(result.optString("loginSessionId"))) return@runOnUiThread
                applyMentionResults(requestId, result, images)
            }
        }
    })
    private val mentionAdapter = object : BaseAdapter() {
        override fun getCount() = mentionCandidates.size
        override fun getItem(position: Int) = mentionCandidates[position]
        override fun getItemId(position: Int) = position.toLong()
        override fun getView(position: Int, convertView: View?, parent: ViewGroup?): View {
            val candidate = getItem(position)
            val item = (convertView as? LinearLayout) ?: LinearLayout(activity).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(12), dp(7), dp(12), dp(7))
                addView(
                    ImageView(activity).apply {
                        scaleType = ImageView.ScaleType.CENTER_CROP
                        clipToOutline = true
                        outlineProvider = object : ViewOutlineProvider() {
                            override fun getOutline(view: View, outline: Outline) {
                                outline.setOval(0, 0, view.width, view.height)
                            }
                        }
                    },
                    LinearLayout.LayoutParams(dp(32), dp(32)).apply {
                        rightMargin = dp(10)
                    },
                )
                addView(
                    TextView(activity).apply { textSize = 15f },
                    LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
                )
            }
            val avatar = item.getChildAt(0) as ImageView
            val label = item.getChildAt(1) as TextView
            label.text = if (candidate.kind == "all") "@${candidate.label}" else candidate.label
            label.setTextColor(onSurface)
            if (candidate.kind == "all") {
                avatar.setImageResource(R.drawable.ic_mention_everyone)
                avatar.setColorFilter(
                    if (darkTheme) Color.rgb(255, 172, 174) else Color.rgb(190, 71, 73),
                )
                avatar.setPadding(dp(6), dp(6), dp(6), dp(6))
                avatar.background = rounded(
                    if (darkTheme) Color.rgb(76, 46, 49) else Color.rgb(255, 235, 236),
                    16,
                )
                return item
            }
            avatar.clearColorFilter()
            avatar.setPadding(0, 0, 0, 0)
            val bitmap = candidate.avatar
            if (bitmap != null) {
                avatar.setImageBitmap(bitmap)
            } else {
                avatar.setImageDrawable(
                    InitialsAvatarDrawable(
                        candidate.fallbackText,
                        candidate.colorSeed,
                        darkTheme,
                    ),
                )
            }
            return item
        }
    }
    private val mentionPopup = ListPopupWindow(activity).apply {
        anchorView = input
        setAdapter(mentionAdapter)
        isModal = true
        setOnDismissListener { cancelMentions() }
        setOnItemClickListener { _, _, position, _ ->
            insertMentionCandidate(mentionCandidates[position])
        }
    }
    private val keyboard = iconButton(
        R.drawable.ic_composer_emoji,
        activity.getString(R.string.composer_emoji),
    ).apply {
        background = transparentRipple(22)
        elevation = dp(5).toFloat()
        translationZ = dp(2).toFloat()
        setPadding(dp(11), dp(11), dp(11), dp(11))
    }
    private val action = iconButton(
        R.drawable.ic_composer_mic,
        activity.getString(R.string.composer_record),
    ).apply {
        isFocusable = false
        isFocusableInTouchMode = false
        background = rounded(primary, 24)
        foreground = transparentRipple(24)
        clipToOutline = true
        applySoftShadow(24, 3.5f)
        setColorFilter(Color.WHITE)
    }
    private val recordingDot = TextView(activity).apply {
        text = "●"
        textSize = 14f
        setTextColor(RECORDING)
        includeFontPadding = false
    }
    private val recordingClock = Chronometer(activity).apply {
        textSize = 14f
        setTextColor(onSurface)
        includeFontPadding = false
    }
    private val recordingHint = TextView(activity).apply {
        text = activity.getString(R.string.composer_record_release_cancel)
        textSize = 13f
        setTextColor(hintColor)
        includeFontPadding = false
        setSingleLine(true)
        ellipsize = android.text.TextUtils.TruncateAt.END
        visibility = View.GONE
    }
    private val recordingStatus = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        visibility = View.GONE
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(10), 0, dp(10), 0)
        background = rounded(surface, 10)
        elevation = dp(6).toFloat()
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        addView(recordingDot, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ))
        addView(recordingClock, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { leftMargin = dp(8) })
        addView(recordingHint, LinearLayout.LayoutParams(
            0,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            1f,
        ).apply { leftMargin = dp(8) })
    }
    private val recordCancelIcon = ImageView(activity).apply {
        setImageResource(R.drawable.ic_composer_delete)
        setColorFilter(RECORDING)
    }
    private val recordCancelLabel = TextView(activity).apply {
        text = activity.getString(R.string.composer_record_cancel)
        textSize = 12f
        setTextColor(RECORDING)
        includeFontPadding = false
        gravity = Gravity.CENTER
        setSingleLine(true)
    }
    private val recordCancelTarget = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        visibility = View.GONE
        setPadding(dp(2), dp(5), dp(2), dp(5))
        background = rounded(surface, 18)
        elevation = dp(6).toFloat()
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        addView(recordCancelIcon, LinearLayout.LayoutParams(dp(26), dp(26)))
        addView(recordCancelLabel, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(16),
        ))
    }
    private val attachmentIcons = mutableListOf<ImageView>()
    private val attachmentLabels = mutableListOf<TextView>()
    private val attachmentMenu = ScrollView(activity).apply {
        visibility = View.GONE
        clipToOutline = true
        elevation = dp(8).toFloat()
        isClickable = true
        overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
        setPadding(dp(7), dp(7), dp(7), dp(7))
    }
    private val attachmentMenuOpen get() = attachmentMenu.visibility == View.VISIBLE
    private val emojiGrid = GridView(activity).apply {
        numColumns = GridView.AUTO_FIT
        columnWidth = dp(44)
        stretchMode = GridView.STRETCH_COLUMN_WIDTH
        verticalSpacing = dp(4)
        horizontalSpacing = dp(2)
        gravity = Gravity.CENTER
        visibility = View.GONE
        setPadding(dp(4), dp(10), dp(4), dp(8))
        background = rounded(surface, 14)
        adapter = object : BaseAdapter() {
            override fun getCount() = EMOJI.size + 1
            override fun getItem(position: Int) =
                if (position == EMOJI.size) "⌫" else EMOJI[position]
            override fun getItemId(position: Int) = position.toLong()
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                return (convertView as? TextView ?: TextView(activity).apply {
                    gravity = Gravity.CENTER
                    textSize = 25f
                    minHeight = dp(44)
                    background = transparentRipple(12)
                }).apply {
                    text = getItem(position)
                    contentDescription =
                        if (position == EMOJI.size) {
                            activity.getString(R.string.composer_backspace)
                        } else {
                            text
                        }
                }
            }
        }
        onItemClickListener = android.widget.AdapterView.OnItemClickListener { _, _, position, _ ->
            if (position == EMOJI.size) {
                deleteBeforeCursor()
            } else {
                val at = input.selectionStart.coerceAtLeast(0)
                input.text?.insert(at, EMOJI[position])
            }
            input.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
        }
    }

    private var attached = false
    @Volatile private var contextId = ""
    private var threadId = 0L
    private var visible = false
    private var applyingSessionText = false
    private var lastReportedLinkUrl: String? = null
    private var currentQuoteMissing = false

    private var voiceHoldPending = false
    private var voiceMicArmed = false
    private var voiceCancelArmed = false
    private val voiceHoldRunnable = Runnable {
        if (!voiceHoldPending || !isInteractiveContext(contextId)) return@Runnable
        voiceHoldPending = false
        voiceMicArmed = true
        closeAttachmentMenu()
        action.setImageResource(R.drawable.ic_composer_mic)
        action.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
        activity.beginNativeVoiceRecording(contextId, threadId)
    }

    private val emitLinkMarkers = Runnable {
        if (!visible || applyingSessionText || contextId.isEmpty()) return@Runnable
        val nextUrl = input.urlMarkers().firstOrNull()?.href
        if (nextUrl == lastReportedLinkUrl) return@Runnable
        lastReportedLinkUrl = nextUrl
        RustComposerBridge.setDetectedLink(composerLease, contextId, nextUrl.orEmpty())
    }

    private var keyboardSurface = KeyboardSurface.CLOSED
    private var imeBottomPx = 0
    private var safeBottomPx = 0
    private var replacementHeightPx = 0
    private var lastSystemKeyboardHeightPx = 0
    private var boundsLeftPx = 0
    private var boundsWidthPx = 0
    private var boundsBottomPx = 0
    private var hasBounds = false
    private var externalPickerSurface: KeyboardSurface? = null
    private var lastEmittedComposerHeightCss: Int? = null
    private var imeAnimationRunning = false

    init {
        input.onUrlMarkersChanged = {
            if (!applyingSessionText) {
                input.removeCallbacks(emitLinkMarkers)
                input.postDelayed(emitLinkMarkers, RustComposerBridge.linkDebounceMs())
            }
        }
        val menuItems = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        attachmentMenu.addView(menuItems)
        fun option(icon: Int, label: Int, action: () -> Unit) {
            menuItems.addView(
                attachmentOption(icon, activity.getString(label), action),
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)).apply {
                    if (menuItems.childCount > 0) topMargin = dp(2)
                },
            )
        }
        option(R.drawable.ic_composer_gallery, R.string.composer_gallery) { emitAttachment("gallery") }
        option(R.drawable.ic_composer_file, R.string.composer_file) { emitAttachment("file") }
        option(R.drawable.ic_composer_contact, R.string.composer_contact) {
            if (isInteractiveContext(contextId)) {
                RustComposerBridge.pickContact(composerLease, contextId)
            }
        }
        applyTheme(darkTheme)
        attachSlot.addView(
            attach,
            FrameLayout.LayoutParams(dp(40), dp(40)).apply {
                gravity = Gravity.START or Gravity.BOTTOM
            },
        )
        row.addView(linkAction, LinearLayout.LayoutParams(dp(40), dp(48)))
        row.addView(attachSlot, LinearLayout.LayoutParams(dp(48), dp(48)))
        val inputWrap = FrameLayout(activity).apply {
            clipChildren = false
            clipToPadding = false
        }
        inputWrap.minimumHeight = dp(48)
        inputWrap.addView(
            input,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { gravity = Gravity.BOTTOM },
        )
        inputWrap.addView(
            keyboard,
            FrameLayout.LayoutParams(dp(44), dp(44)).apply {
                gravity = Gravity.END or Gravity.BOTTOM
            },
        )
        inputWrap.addView(
            recordingStatus,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                dp(40),
            ).apply {
                gravity = Gravity.END or Gravity.BOTTOM
                rightMargin = dp(6)
                bottomMargin = dp(4)
            },
        )
        input.setPadding(dp(14), dp(11), dp(48), dp(11))
        inputSurface.addView(
            quoteBar,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(34),
            ),
        )
        inputSurface.addView(
            inputWrap,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ),
        )
        row.addView(
            inputSurface,
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                gravity = Gravity.BOTTOM
            },
        )
        row.addView(
            action,
            LinearLayout.LayoutParams(dp(48), dp(48)).apply {
                leftMargin = dp(8)
            },
        )
        val rowHost = FrameLayout(activity).apply {
            clipChildren = false
            addView(
                row,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    Gravity.BOTTOM,
                ),
            )
            addView(
                recordCancelTarget,
                FrameLayout.LayoutParams(dp(48), dp(62), Gravity.END or Gravity.BOTTOM).apply {
                    bottomMargin = dp(60)
                },
            )
        }
        root.addView(
            rowHost,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { gravity = Gravity.CENTER_HORIZONTAL },
        )
        root.addView(
            emojiGrid,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(280),
            ).apply { topMargin = dp(8) },
        )

        input.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                refreshAction()
                postGeometry()
            }
            override fun afterTextChanged(s: Editable?) {
                if (!applyingSessionText) {
                    queryMentionsAtCursor()
                }
            }
        })
        input.setOnClickListener {
            closeAttachmentMenu()
            if (keyboardSurface == KeyboardSurface.EMOJI) switchToSystemKeyboard()
            if (contextId.isNotEmpty()) {
                RustComposerBridge.reportInteraction(composerLease, contextId)
            }
        }
        keyboard.setOnClickListener {
            closeAttachmentMenu()
            if (
                keyboardSurface == KeyboardSurface.EMOJI ||
                keyboardSurface == KeyboardSurface.TO_SYSTEM
            ) {
                switchToSystemKeyboard()
            } else {
                showEmojiKeyboard()
            }
        }
        attachSlot.setOnClickListener { toggleAttachmentMenu() }
        quoteText.setOnClickListener {
            if (isInteractiveContext(contextId)) {
                RustComposerBridge.activateQuote(composerLease, contextId)
            }
        }
        quoteClose.setOnClickListener {
            if (isInteractiveContext(contextId)) {
                RustComposerBridge.clearQuote(composerLease, contextId)
            }
        }
        action.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    if (!isInteractiveContext(contextId)) return@setOnTouchListener false
                    voiceCancelArmed = false
                    voiceMicArmed = false
                    voiceHoldPending = true
                    action.isPressed = true
                    val hasDraft = hasNonWhitespaceDraft()
                    action.removeCallbacks(voiceHoldRunnable)
                    action.postDelayed(
                        voiceHoldRunnable,
                        RustComposerBridge.voiceHoldThresholdMs(hasDraft),
                    )
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    if (activity.nativeVoiceRecording(contextId)) {
                        val next = isInsideVoiceCancelTarget(event)
                        if (next && !voiceCancelArmed) {
                            action.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                        }
                        voiceCancelArmed = next
                        updateVoiceCancelState(next)
                        action.alpha = if (next) 0.45f else 1f
                        true
                    } else {
                        true
                    }
                }
                MotionEvent.ACTION_UP -> {
                    action.isPressed = false
                    action.removeCallbacks(voiceHoldRunnable)
                    if (voiceHoldPending) {
                        voiceHoldPending = false
                        voiceMicArmed = false
                        closeAttachmentMenu()
                        if (hasNonWhitespaceDraft()) {
                            emitSend()
                        }
                        true
                    } else if (activity.nativeVoiceRecording(contextId)) {
                        voiceMicArmed = false
                        action.alpha = 1f
                        activity.finishNativeVoiceRecording(cancel = voiceCancelArmed)
                        true
                    } else {
                        voiceMicArmed = false
                        activity.cancelPendingNativeVoiceStart()
                        refreshAction()
                        true
                    }
                }
                MotionEvent.ACTION_CANCEL -> {
                    action.isPressed = false
                    action.removeCallbacks(voiceHoldRunnable)
                    voiceHoldPending = false
                    voiceMicArmed = false
                    if (activity.nativeVoiceRecording(contextId)) {
                        action.alpha = 1f
                        activity.finishNativeVoiceRecording(cancel = true)
                    } else {
                        activity.cancelPendingNativeVoiceStart()
                        refreshAction()
                    }
                    true
                }
                else -> false
            }
        }
        row.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> positionAttachmentMenu() }
        root.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
            constrainComposerWidth()
            positionAttachmentMenu()
            emitGeometry()
        }
    }

    private var panelGeneration = 0L
    internal fun panelObservationGeneration(): Long = panelGeneration

    private fun hasNonWhitespaceDraft(): Boolean {
        val text = input.text?.toString().orEmpty()
        return text.trim().isNotEmpty() || input.mentionRanges().isNotEmpty()
    }

    private fun setInteractive(enabled: Boolean) {
        if (root.isEnabled == enabled) return
        root.isEnabled = enabled
        root.alpha = if (enabled) 1f else 0.55f
        root.importantForAccessibility = if (enabled) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
            else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        input.isEnabled = enabled
        if (!enabled) {
            action.removeCallbacks(voiceHoldRunnable)
            voiceHoldPending = false
            voiceMicArmed = false
            activity.cancelComposerVoice()
            root.cancelPendingInputEvents()
            mentionPopup.dismiss()
            closeAttachmentMenu()
        }
    }

    internal fun isInteractiveContext(id: String): Boolean =
        visible && root.isEnabled && contextId.isNotEmpty() && contextId == id

    private fun assignContext(id: String) {
        closeAttachmentMenu()
        action.removeCallbacks(voiceHoldRunnable)
        voiceHoldPending = false
        voiceMicArmed = false
        root.cancelPendingInputEvents()
        input.removeCallbacks(emitLinkMarkers)
        cancelMentions()
        mentionPopup.dismiss()
        externalPickerSurface = null
        panelGeneration += 1
        contextId = id
        lastEmittedComposerHeightCss = null
    }

    // ---------- Rust ComposerSessionRuntime Callbacks ----------

    private fun handleSessionAttach(payload: JSONObject) {
        val snapshot = payload.optJSONObject("snapshot") ?: return
        val id = snapshot.optString("contextId")
        if (id.isBlank()) return
        activity.cancelComposerVoice()
        assignContext(id)
        threadId = snapshot.optLong("threadId", 0L)

        val presentation = payload.optJSONObject("presentation")
        if (presentation != null) {
            applyPresentationObject(presentation)
        } else {
            setInteractive(true)
        }

        hasBounds = false
        applySnapshotContent(snapshot)
        ensureAttached()
        visible = true
        root.animate().cancel()
        root.animate().setListener(null)
        root.alpha = if (root.isEnabled) 1f else 0.55f
        root.translationY = 0f
        if (root.visibility != View.VISIBLE) root.rotationX = 90f
        root.visibility = View.INVISIBLE
        updateBottom()
        postGeometry()
    }

    private fun handleSessionEvent(event: JSONObject) {
        when (event.optString("kind")) {
            "replace" -> {
                val snapshot = event.optJSONObject("snapshot") ?: return
                if (snapshot.optString("contextId") != contextId) return
                applySnapshotContent(snapshot)
            }
            "quote" -> {
                if (event.optString("contextId") != contextId) return
                val quote = if (event.isNull("quote")) null else event.optJSONObject("quote")
                applyQuoteView(quote)
            }
            "link" -> {
                if (event.optString("contextId") != contextId) return
                applyLinkView(event.optJSONObject("link"))
            }
            "sendRejected" -> {
                // Keep live EditText content intact; WebView host displays localized toast.
            }
        }
    }

    private fun handlePresentationPatch(payload: JSONObject) {
        if (payload.optString("contextId") != contextId) return
        val patch = payload.optJSONObject("patch") ?: return
        applyPresentationObject(patch)
    }

    private fun applyPresentationObject(obj: JSONObject) {
        if (obj.has("theme")) {
            applyTheme(
                when (obj.optString("theme", "system")) {
                    "dark" -> true
                    "light" -> false
                    else -> isDark
                },
            )
        }
        if (obj.has("placeholder")) {
            val placeholder = obj.optString("placeholder")
            if (placeholder.isNotEmpty()) input.hint = placeholder
        }
        if (obj.has("mentionAllLabel")) {
            mentionAllLabel = obj.optString("mentionAllLabel")
        }
        if (obj.has("mentionsEnabled")) {
            val enabled = obj.optBoolean("mentionsEnabled", false)
            if (mentionsEnabled && !enabled) {
                cancelMentions()
                mentionPopup.dismiss()
            }
            mentionsEnabled = enabled
        }
        if (obj.has("enabled")) {
            setInteractive(obj.optBoolean("enabled", true))
        }
    }

    private fun handleBounds(payload: JSONObject) {
        val targetContextId = payload.optString("contextId")
        if (targetContextId.isBlank() || targetContextId != contextId) return
        val bounds = payload.optJSONObject("bounds") ?: return

        if (!visible) {
            ensureAttached()
            visible = true
            root.animate().cancel()
            root.animate().setListener(null)
            if (root.visibility != View.VISIBLE) root.rotationX = 90f
            root.visibility = View.INVISIBLE
            lastEmittedComposerHeightCss = null
        }

        boundsLeftPx = Math.round(bounds.optDouble("left") * density).toInt().coerceAtLeast(0)
        boundsWidthPx = Math.round(bounds.optDouble("width") * density).toInt().coerceAtLeast(dp(1))
        boundsBottomPx = Math.round(
            (bounds.optDouble("top") + bounds.optDouble("height")) * density,
        ).toInt()
        hasBounds = true
        applyBounds()
        postGeometry()
        root.post {
            if (!visible || targetContextId != contextId) return@post
            hingeComposer()
            root.animate().cancel()
            root.animate().setListener(null)
            root.visibility = View.VISIBLE
            root.animate()
                .rotationX(0f)
                .setDuration(COMPOSER_FLIP_DURATION_MS)
                .setInterpolator(fadeInterpolator)
                .start()
        }
    }

    private fun applySnapshotContent(snapshot: JSONObject) {
        input.removeCallbacks(emitLinkMarkers)
        cancelMentions()
        mentionQueryStart = -1
        mentionPopup.dismiss()

        val linkObj = snapshot.optJSONObject("link")
        lastReportedLinkUrl = if (linkObj != null && !linkObj.isNull("url")) {
            linkObj.optString("url").takeIf { it.isNotBlank() }
        } else {
            null
        }

        applyingSessionText = true
        try {
            input.setText("")
            val segments = snapshot.optJSONArray("segments") ?: JSONArray()
            for (i in 0 until segments.length()) {
                val seg = segments.optJSONObject(i) ?: continue
                when (seg.optString("kind")) {
                    "text" -> {
                        val txt = seg.optString("text")
                        if (txt.isNotEmpty()) {
                            input.text?.append(txt)
                        }
                    }
                    "mention" -> {
                        val id = seg.optString("id")
                        val label = seg.optString("label")
                        if (id.isNotEmpty() && label.isNotEmpty()) {
                            val kind = if (id == COMPOSER_ALL_MENTION_ID) "all" else "user"
                            val (fg, bg) = mentionColors(kind)
                            input.appendRestoredMention(
                                kind,
                                id,
                                label,
                                fg,
                                bg,
                                dp(3),
                                dp(4).toFloat(),
                            )
                        }
                    }
                }
            }
            input.setSelection(input.length())
        } finally {
            applyingSessionText = false
        }

        input.removeCallbacks(emitLinkMarkers)
        val quoteObj = if (snapshot.isNull("quote")) null else snapshot.optJSONObject("quote")
        applyQuoteView(quoteObj)
        applyLinkView(linkObj)
        refreshAction()
        postGeometry()
    }

    private fun applyQuoteView(quote: JSONObject?) {
        if (quote == null) {
            currentQuoteMissing = false
            quoteText.text = ""
            quoteBar.visibility = View.GONE
            root.requestLayout()
            postGeometry()
            return
        }
        val state = quote.optString("state")
        currentQuoteMissing = state == "missing"
        val summary = when (state) {
            "loading" -> activity.getString(R.string.composer_quote_loading)
            "missing" -> activity.getString(R.string.composer_quote_missing)
            "ready" -> formatPreviewPresentation(quote.optJSONObject("preview"))
            else -> ""
        }
        quoteText.text = summary
        applyQuoteColors()
        quoteBar.visibility = View.VISIBLE
        root.requestLayout()
        postGeometry()
    }

    private fun formatPreviewPresentation(preview: JSONObject?): String {
        if (preview == null) return ""
        val kind = preview.optString("kind")
        val text = if (preview.isNull("text")) "" else preview.optString("text")
        if (kind == "text") return text
        if (kind == "file-set" && preview.has("count") && !preview.isNull("count")) {
            return activity.getString(R.string.composer_preview_file_group_count, preview.optInt("count"))
        }
        val labelRes = when (kind) {
            "photo" -> R.string.composer_preview_photo
            "video" -> R.string.composer_preview_video
            "file" -> R.string.composer_preview_file
            "voice" -> R.string.composer_preview_voice
            "file-set" -> R.string.composer_preview_file_group
            "contact" -> R.string.composer_preview_contact
            "history" -> R.string.composer_preview_history
            "system" -> R.string.composer_preview_system
            "call" -> R.string.composer_preview_call
            "call-missed" -> R.string.composer_preview_call_missed
            "call-failed" -> R.string.composer_preview_call_failed
            "call-unreachable" -> R.string.composer_preview_call_unreachable
            "call-declined" -> R.string.composer_preview_call_declined
            "call-cancelled" -> R.string.composer_preview_call_cancelled
            else -> 0
        }
        val label = if (labelRes != 0) activity.getString(labelRes) else ""
        return if (text.isNotEmpty() && label.isNotEmpty()) "$label $text" else label.ifEmpty { text }
    }

    private fun applyLinkView(link: JSONObject?) {
        val url = if (link != null && !link.isNull("url")) {
            link.optString("url").takeIf { it.isNotBlank() }
        } else {
            null
        }
        lastReportedLinkUrl = url
        if (url == null) {
            linkAction.visibility = View.GONE
            linkAction.alpha = 1f
            linkAction.setColorFilter(secondary)
            return
        }
        linkAction.visibility = View.VISIBLE
        when (link?.optString("status", "idle")) {
            "pending" -> {
                linkAction.alpha = 0.6f
                linkAction.setColorFilter(primary)
            }
            "succeeded" -> {
                linkAction.alpha = 1f
                linkAction.setColorFilter(primary)
            }
            "failed" -> {
                linkAction.alpha = 1f
                linkAction.setColorFilter(RECORDING)
            }
            else -> {
                linkAction.alpha = 1f
                linkAction.setColorFilter(secondary)
            }
        }
    }

    private fun buildSegmentsJson(): String {
        val rawText = input.text?.toString().orEmpty()
        val validRanges = NativeMentionLogic.validRanges(rawText, input.mentionRanges())
        val out = JSONArray()
        var cursor = 0
        for (range in validRanges) {
            if (range.start > cursor) {
                out.put(JSONObject().apply {
                    put("kind", "text")
                    put("text", rawText.substring(cursor, range.start))
                })
            }
            val chipId = if (range.kind == "all") COMPOSER_ALL_MENTION_ID else range.id
            out.put(JSONObject().apply {
                put("kind", "mention")
                put("id", chipId)
                put("label", range.label)
            })
            cursor = range.end
        }
        if (cursor < rawText.length) {
            out.put(JSONObject().apply {
                put("kind", "text")
                put("text", rawText.substring(cursor))
            })
        }
        return out.toString()
    }

    // ---------- Voice Recording & Keyboard Lifecycle ----------

    fun onVoiceRecordingStarted() {
        recordingClock.base = android.os.SystemClock.elapsedRealtime()
        updateVoiceCancelState(false)
        recordingStatus.visibility = View.VISIBLE
        recordCancelTarget.visibility = View.VISIBLE
        recordingClock.start()
        keyboard.visibility = View.INVISIBLE
        action.background = rounded(RECORDING, 24)
        action.setImageResource(R.drawable.ic_composer_mic)
        action.contentDescription = activity.getString(R.string.composer_recording)
    }

    fun onVoiceRecordingFinished() {
        voiceMicArmed = false
        recordingClock.stop()
        recordingStatus.visibility = View.GONE
        recordCancelTarget.visibility = View.GONE
        keyboard.visibility = View.VISIBLE
        action.background = rounded(primary, 24)
        action.alpha = 1f
        refreshAction()
    }

    fun onVoiceRecordingCapped() {
        recordingClock.stop()
    }

    private fun updateVoiceCancelState(cancel: Boolean) {
        recordingClock.setTextColor(onSurface)
        recordingHint.visibility = if (cancel) View.VISIBLE else View.GONE
        recordingHint.setTextColor(RECORDING)
        recordCancelTarget.background = rounded(if (cancel) RECORDING else surface, 18)
        recordCancelIcon.setColorFilter(if (cancel) Color.WHITE else RECORDING)
        recordCancelLabel.setTextColor(if (cancel) Color.WHITE else RECORDING)
        action.background = rounded(if (cancel) secondary else RECORDING, 24)
        recordingStatus.contentDescription = activity.getString(
            if (cancel) R.string.composer_recording_cancel else R.string.composer_recording,
        )
    }

    private fun isInsideVoiceCancelTarget(event: MotionEvent): Boolean {
        if (recordCancelTarget.visibility != View.VISIBLE) return false
        val location = IntArray(2)
        recordCancelTarget.getLocationOnScreen(location)
        val tolerance = dp(14)
        return event.rawX >= location[0] - tolerance &&
            event.rawX <= location[0] + recordCancelTarget.width + tolerance &&
            event.rawY >= location[1] - tolerance &&
            event.rawY <= location[1] + recordCancelTarget.height + tolerance
    }

    fun restoreAfterExternalPicker() {
        val previous = externalPickerSurface ?: return
        externalPickerSurface = null
        when (previous) {
            KeyboardSurface.SYSTEM -> {
                keyboardSurface = KeyboardSurface.SYSTEM
                input.requestFocus()
                requestNativeIme(true)
            }
            KeyboardSurface.EMOJI, KeyboardSurface.TO_SYSTEM -> {
                keyboardSurface = KeyboardSurface.EMOJI
                emojiGrid.visibility = View.VISIBLE
                keyboard.setImageResource(R.drawable.ic_composer_keyboard)
                updateBottom()
                postGeometry()
            }
            KeyboardSurface.CLOSED -> Unit
        }
        updateKeyboardButtonState()
    }

    /** Hide the native overlay (avoidance or session detach) without erasing in-memory EditText content. */
    fun hide(requestContextId: String) {
        if (!visible || requestContextId != contextId) return
        action.removeCallbacks(voiceHoldRunnable)
        voiceHoldPending = false
        voiceMicArmed = false
        activity.cancelComposerVoice()
        root.cancelPendingInputEvents()
        input.removeCallbacks(emitLinkMarkers)
        cancelMentions()
        mentionPopup.dismiss()
        closeAttachmentMenu()
        dismissKeyboard()
        visible = false
        val hidingContext = contextId
        hingeComposer()
        root.animate().cancel()
        root.animate()
            .rotationX(90f)
            .setDuration(COMPOSER_FLIP_DURATION_MS)
            .setInterpolator(fadeInterpolator)
            .setListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) {
                    root.animate().setListener(null)
                    if (visible || contextId != hidingContext) return
                    root.visibility = View.GONE
                    hasBounds = false
                }
            })
            .start()
        emitGeometry()
    }

    /** Final Activity teardown: detach active session through Rust single save exit and close JNI leases. */
    fun destroy() {
        if (destroyed) return
        destroyed = true
        val activeCtx = contextId
        val finalSegments = if (activeCtx.isNotEmpty()) buildSegmentsJson() else "[]"
        action.removeCallbacks(voiceHoldRunnable)
        voiceHoldPending = false
        voiceMicArmed = false
        closeAttachmentMenu()
        (attachmentMenu.parent as? ViewGroup)?.removeView(attachmentMenu)
        input.removeCallbacks(emitLinkMarkers)
        root.cancelPendingInputEvents()
        RustComposerBridge.close(composerLease, activeCtx, finalSegments)
        RustMentionBridge.close(mentionLease)
        mentionCandidates.clear()
        mentionPopup.dismiss()
        root.animate().cancel()
        visible = false
    }

    fun updateInsets(imeBottomDevicePx: Int, safeBottomDevicePx: Int) {
        updateInsetsState(
            imeBottomDevicePx,
            safeBottomDevicePx,
            updateVisualPosition = !imeAnimationRunning,
        )
        postGeometry()
    }

    fun updateImeAnimationProgress(imeBottomDevicePx: Int, safeBottomDevicePx: Int) {
        updateInsetsState(
            imeBottomDevicePx,
            safeBottomDevicePx,
            updateVisualPosition = true,
        )
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            emitGeometry()
        }
    }

    private fun updateInsetsState(
        imeBottomDevicePx: Int,
        safeBottomDevicePx: Int,
        updateVisualPosition: Boolean,
    ) {
        imeBottomPx = imeBottomDevicePx.coerceAtLeast(0)
        safeBottomPx = safeBottomDevicePx.coerceAtLeast(0)
        val systemKeyboardHeightPx = (imeBottomPx - safeBottomPx).coerceAtLeast(0)
        if (
            (keyboardSurface == KeyboardSurface.SYSTEM ||
                keyboardSurface == KeyboardSurface.TO_SYSTEM) &&
            systemKeyboardHeightPx > dp(80)
        ) {
            lastSystemKeyboardHeightPx = systemKeyboardHeightPx
        }
        when {
            keyboardSurface == KeyboardSurface.TO_SYSTEM &&
                Build.VERSION.SDK_INT < Build.VERSION_CODES.R &&
                imeBottomPx > safeBottomPx + dp(80) -> completeSystemHandoff()
            keyboardSurface != KeyboardSurface.EMOJI &&
                keyboardSurface != KeyboardSurface.TO_SYSTEM &&
                input.hasFocus() &&
                imeBottomPx > safeBottomPx + dp(24) -> keyboardSurface = KeyboardSurface.SYSTEM
        }
        if (updateVisualPosition) updateBottom()
    }

    fun onImeAnimationEnd() {
        imeAnimationRunning = false
        if (
            keyboardSurface == KeyboardSurface.TO_SYSTEM &&
            imeBottomPx > safeBottomPx + dp(80)
        ) {
            completeSystemHandoff()
        }
        updateBottom()
        postGeometry()
    }

    fun onImeAnimationPrepare() {
        imeAnimationRunning = true
    }

    fun canHandleBack(): Boolean =
        (visible && attachmentMenuOpen) || (visible && keyboardIsOpen())

    fun handleBack(): Boolean {
        if (visible && attachmentMenuOpen) {
            closeAttachmentMenu()
            return true
        }
        if (!visible || !keyboardIsOpen()) return false
        dismissKeyboard()
        return true
    }

    fun handleOutsideTouch(event: MotionEvent) {
        if (!visible || event.actionMasked != MotionEvent.ACTION_DOWN) return
        if (attachmentMenuOpen) {
            val menuBounds = Rect()
            attachmentMenu.getGlobalVisibleRect(menuBounds)
            if (menuBounds.contains(event.rawX.toInt(), event.rawY.toInt())) return
            val attachBounds = Rect()
            attachSlot.getGlobalVisibleRect(attachBounds)
            if (!attachBounds.contains(event.rawX.toInt(), event.rawY.toInt())) closeAttachmentMenu()
            return
        }
        if (!keyboardIsOpen()) return
        val bounds = Rect()
        root.getGlobalVisibleRect(bounds)
        if (!bounds.contains(event.rawX.toInt(), event.rawY.toInt())) dismissKeyboard()
    }

    private fun ensureAttached() {
        if (attached) return
        val decor = activity.window.decorView as ViewGroup
        decor.addView(
            root,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM,
            ),
        )
        decor.addView(
            attachmentMenu,
            FrameLayout.LayoutParams(dp(144), ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.LEFT),
        )
        attached = true
    }

    private fun showEmojiKeyboard() {
        if (!visible || keyboardSurface == KeyboardSurface.EMOJI) return
        val knownSystemHeightPx = maxOf(
            lastSystemKeyboardHeightPx,
            (imeBottomPx - safeBottomPx).coerceAtLeast(0),
        )
        replacementHeightPx =
            if (knownSystemHeightPx > dp(80)) {
                (knownSystemHeightPx - dp(EMOJI_GAP_DP)).coerceAtLeast(0)
            } else {
                dp(DEFAULT_EMOJI_HEIGHT_DP)
            }
        imeBottomPx = safeBottomPx
        val params = emojiGrid.layoutParams as LinearLayout.LayoutParams
        params.height = replacementHeightPx
        emojiGrid.layoutParams = params
        keyboardSurface = KeyboardSurface.EMOJI
        emojiGrid.visibility = View.VISIBLE
        keyboard.setImageResource(R.drawable.ic_composer_keyboard)
        keyboard.contentDescription = activity.getString(R.string.composer_system_keyboard)
        updateKeyboardButtonState()
        updateBottom()
        postGeometry()
        val generation = ++panelGeneration
        root.post { if (generation == panelGeneration && visible) requestNativeIme(false) }
    }

    private fun switchToSystemKeyboard() {
        if (!visible) return
        if (keyboardSurface != KeyboardSurface.EMOJI) {
            input.requestFocus()
            requestNativeIme(true)
            return
        }
        panelGeneration += 1
        keyboardSurface = KeyboardSurface.TO_SYSTEM
        activity.publishInputPanel(this)
        updateKeyboardButtonState()
        input.requestFocus()
        requestNativeIme(true)
        val generation = panelGeneration
        input.postDelayed({
            if (generation != panelGeneration || !visible) return@postDelayed
            if (NativeComposerGeometry.shouldCompleteHandoffFallback(
                    isToSystem = keyboardSurface == KeyboardSurface.TO_SYSTEM,
                    imeAnimationRunning = imeAnimationRunning,
                    keyboardHeightPx = (imeBottomPx - safeBottomPx).coerceAtLeast(0),
                    minimumKeyboardHeightPx = dp(80),
                )
            ) {
                completeSystemHandoff()
            }
        }, IME_HANDOFF_FALLBACK_MS)
    }

    private fun dismissKeyboard() {
        panelGeneration += 1
        keyboardSurface = KeyboardSurface.CLOSED
        emojiGrid.visibility = View.GONE
        keyboard.setImageResource(R.drawable.ic_composer_emoji)
        keyboard.contentDescription = activity.getString(R.string.composer_emoji)
        updateKeyboardButtonState()
        input.clearFocus()
        requestNativeIme(false)
        updateBottom()
        postGeometry()
    }

    private fun completeSystemHandoff() {
        keyboardSurface = KeyboardSurface.SYSTEM
        emojiGrid.visibility = View.GONE
        keyboard.setImageResource(R.drawable.ic_composer_emoji)
        keyboard.contentDescription = activity.getString(R.string.composer_emoji)
        updateKeyboardButtonState()
        updateBottom()
        postGeometry()
    }

    private fun requestNativeIme(show: Boolean) {
        val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        val controller = WindowInsetsControllerCompat(activity.window, input)
        if (show) {
            input.requestFocus()
            val owner = contextId
            input.post {
                if (!isInteractiveContext(owner)) return@post
                controller.show(WindowInsetsCompat.Type.ime())
                imm.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT)
            }
        } else {
            controller.hide(WindowInsetsCompat.Type.ime())
            imm.hideSoftInputFromWindow(input.windowToken, 0)
        }
    }

    private fun hingeComposer() {
        root.pivotX = root.width / 2f
        root.pivotY = root.height.toFloat()
        root.cameraDistance = 8000f * density
    }

    private fun updateBottom() {
        if (!attached) return
        applyBounds()
    }

    private fun applyBounds() {
        if (!attached) return
        val params = root.layoutParams as FrameLayout.LayoutParams
        val keyboardBottom =
            if (
                keyboardSurface == KeyboardSurface.EMOJI ||
                keyboardSurface == KeyboardSurface.TO_SYSTEM
            ) {
                safeBottomPx
            } else {
                maxOf(imeBottomPx, safeBottomPx)
            }
        val decor = activity.window.decorView
        val webView = SomsBridge.webView ?: return
        val webLocation = IntArray(2)
        val decorLocation = IntArray(2)
        webView.getLocationInWindow(webLocation)
        decor.getLocationInWindow(decorLocation)
        val offsetX = webLocation[0] - decorLocation[0]
        val offsetY = webLocation[1] - decorLocation[1]
        val boundsGap =
            if (hasBounds) {
                NativeComposerGeometry.bottomGap(decor.height, boundsBottomPx, offsetY)
            } else {
                0
            }
        val bottomMargin = keyboardBottom + boundsGap
        val leftMargin = if (hasBounds) boundsLeftPx + offsetX else params.leftMargin
        val width = if (hasBounds) boundsWidthPx else params.width
        if (params.bottomMargin == bottomMargin &&
            params.leftMargin == leftMargin && params.width == width) return
        params.bottomMargin = bottomMargin
        params.leftMargin = leftMargin
        params.width = width
        root.layoutParams = params
    }

    private fun refreshAction() {
        if (recordingStatus.visibility == View.VISIBLE) return
        val hasText = hasNonWhitespaceDraft() && !voiceMicArmed
        action.setImageResource(
            if (hasText) R.drawable.ic_composer_send
            else R.drawable.ic_composer_mic,
        )
        action.contentDescription = activity.getString(
            if (hasText) R.string.composer_send_record else R.string.composer_record,
        )
    }

    private fun deleteBeforeCursor() {
        if (input.deleteMentionBeforeCursor()) return
        val end = input.selectionStart
        if (end <= 0) return
        val text = input.text ?: return
        val start = Character.offsetByCodePoints(text, end, -1)
        text.delete(start, end)
    }

    private fun emitSend() {
        if (!hasNonWhitespaceDraft() || !isInteractiveContext(contextId)) return
        // Do NOT clear input locally before Rust validates quote state:
        // Rust pushes a `replace` snapshot with empty segments on accepted send,
        // or rejects send while preserving the user's draft if the quote is missing.
        RustComposerBridge.send(composerLease, contextId, buildSegmentsJson())
    }

    private fun queryMentionsAtCursor() {
        if (!mentionsEnabled || !visible || input.selectionStart != input.selectionEnd) {
            cancelMentions()
            mentionQueryStart = -1
            mentionPopup.dismiss()
            return
        }
        val editable = input.text ?: return
        val query = NativeMentionLogic.query(editable, input.selectionStart)
        if (query == null) {
            cancelMentions()
            mentionQueryStart = -1
            mentionPopup.dismiss()
            return
        }
        mentionQueryStart = query.start
        val requestId = ++mentionRequestId
        latestMentionRequestId = requestId
        runCatching {
            RustMentionBridge.query(mentionLease, threadId, contextId, requestId, query.query, mentionAllLabel)
        }.onFailure {
            android.util.Log.w("NativeComposer", "Mention query unavailable", it)
            cancelMentions()
            mentionPopup.dismiss()
        }
    }

    private fun applyMentionResults(requestId: Long, result: JSONObject, images: List<Bitmap?>) {
        if (
            requestId != latestMentionRequestId ||
            mentionQueryStart < 0 ||
            !visible
        ) return
        val items = result.optJSONArray("items") ?: JSONArray()
        mentionCandidates.clear()
        for (index in 0 until items.length()) {
            val item = items.optJSONObject(index) ?: continue
            val kind = item.optString("kind")
            val id = item.optString("id")
            val label = item.optString("label")
            if ((kind != "user" && kind != "all") || id.isBlank() || label.isBlank()) continue
            mentionCandidates += MentionCandidate(
                kind, id, label,
                images.getOrNull(item.optInt("avatarIndex", -1)),
                label.take(1), item.optString("colorSeed", id),
            )
        }
        mentionAdapter.notifyDataSetChanged()
        if (mentionCandidates.isEmpty()) {
            mentionPopup.dismiss()
        } else {
            mentionPopup.width = input.width.coerceAtLeast(dp(220))
            mentionPopup.height = ViewGroup.LayoutParams.WRAP_CONTENT
            mentionPopup.show()
        }
    }

    private fun mentionColors(kind: String): Pair<Int, Int> {
        val fg = if (kind == "all") Color.rgb(190, 71, 73)
        else if (darkTheme) Color.rgb(129, 184, 255) else Color.rgb(28, 100, 190)
        val bg = if (kind == "all") Color.argb(35, 220, 70, 80)
        else Color.argb(28, 50, 130, 230)
        return fg to bg
    }

    private fun insertMentionCandidate(candidate: MentionCandidate) {
        val start = mentionQueryStart
        if (start < 0) return
        mentionPopup.dismiss()
        mentionQueryStart = -1
        val (mentionForeground, mentionBackground) = mentionColors(candidate.kind)
        input.insertMention(
            start,
            candidate.kind,
            candidate.id,
            candidate.label,
            mentionForeground,
            mentionBackground,
            dp(3),
            dp(4).toFloat(),
        )
    }

    private fun cancelMentions() {
        latestMentionRequestId = ++mentionRequestId
        RustMentionBridge.cancel(mentionLease)
        mentionCandidates.clear()
        mentionAdapter.notifyDataSetChanged()
    }

    private fun toggleAttachmentMenu() {
        if (attachmentMenuOpen) return closeAttachmentMenu()
        if (!isInteractiveContext(contextId)) return
        cancelMentions()
        attachmentMenu.visibility = View.VISIBLE
        positionAttachmentMenu()
        updateAttachmentButtonState()
        attachmentMenu.alpha = 0f
        attachmentMenu.translationY = dp(6).toFloat()
        attachmentMenu.animate().alpha(1f).translationY(0f)
            .setDuration(140L).setInterpolator(enterInterpolator).start()
    }

    private fun closeAttachmentMenu() {
        if (!attachmentMenuOpen) return
        attachmentMenu.animate().cancel()
        attachmentMenu.cancelPendingInputEvents()
        attachmentMenu.visibility = View.GONE
        updateAttachmentButtonState()
    }

    private fun positionAttachmentMenu() {
        if (!attachmentMenuOpen) return
        val decor = activity.window.decorView
        val anchor = IntArray(2)
        val origin = IntArray(2)
        row.getLocationInWindow(anchor)
        decor.getLocationInWindow(origin)
        val topInset = ViewCompat.getRootWindowInsets(root)
            ?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())?.top ?: 0
        val params = attachmentMenu.layoutParams as FrameLayout.LayoutParams
        params.width = minOf(row.width, maxOf(dp(144), attachmentMenu.minimumWidth))
        params.leftMargin = anchor[0] - origin[0]
        params.bottomMargin = decor.height - (anchor[1] - origin[1]) + dp(8)
        params.topMargin = topInset
        attachmentMenu.layoutParams = params
    }

    private fun emitAttachment(source: String) {
        if (!isInteractiveContext(contextId)) return
        externalPickerSurface = keyboardSurface
        RustComposerBridge.pickAttachment(composerLease, contextId, source)
    }

    private fun acceptPastedFiles(uris: List<android.net.Uri>) {
        val pastedContextId = contextId
        NativeUploadManager.acceptForComposer(activity.applicationContext, uris, "auto") { items ->
            activity.runOnUiThread {
                if (pastedContextId != contextId || !visible || destroyed) {
                    return@runOnUiThread
                }
                RustComposerBridge.confirmPaste(composerLease, contextId, items.toString())
            }
        }
    }

    internal fun replacementPanelHeightCss(): Int? {
        if (!visible || (keyboardSurface != KeyboardSurface.EMOJI &&
                keyboardSurface != KeyboardSurface.TO_SYSTEM)) return null
        val webView = SomsBridge.webView ?: return null
        val gridLocation = IntArray(2)
        val webLocation = IntArray(2)
        emojiGrid.getLocationOnScreen(gridLocation)
        webView.getLocationOnScreen(webLocation)
        val top = gridLocation[1] - (emojiGrid.layoutParams as LinearLayout.LayoutParams).topMargin
        val bottom = gridLocation[1] + emojiGrid.height
        val overlap = (minOf(bottom, webLocation[1] + webView.height) -
            maxOf(top, webLocation[1])).coerceAtLeast(0)
        return NativeComposerGeometry.toCssPx(overlap, density)
    }

    internal fun handingPanelToSystem(): Boolean =
        visible && keyboardSurface == KeyboardSurface.TO_SYSTEM

    private fun postGeometry() {
        val owner = contextId
        root.post {
            if (visible && owner == contextId) emitGeometry()
        }
    }

    private fun emitGeometry() {
        if (contextId.isEmpty() || destroyed) return
        activity.publishInputPanel(this)
        val composerBasePx = NativeComposerGeometry.barHeight(row.height, root.paddingTop)
        if (visible && row.height == 0) return
        val visibleComposerHeightPx =
            if (visible) composerBasePx.coerceAtLeast(0) else 0
        val composerHeightCss =
            NativeComposerGeometry.toCssPx(visibleComposerHeightPx, density)
        if (!NativeComposerGeometry.shouldEmit(lastEmittedComposerHeightCss, composerHeightCss)) return
        lastEmittedComposerHeightCss = composerHeightCss
        RustComposerBridge.reportGeometry(composerLease, contextId, composerHeightCss)
    }

    private fun constrainComposerWidth() {
        if (root.width == 0) return
        val available = (root.width - root.paddingLeft - root.paddingRight).coerceAtLeast(0)
        val target = minOf(available, dp(MAX_COMPOSER_WIDTH_DP))
        val rowHost = row.parent as? View ?: return
        val params = rowHost.layoutParams as LinearLayout.LayoutParams
        if (params.width == target) return
        params.width = target
        params.gravity = Gravity.CENTER_HORIZONTAL
        rowHost.layoutParams = params
    }

    private fun applyQuoteColors() {
        if (currentQuoteMissing) {
            quoteAccent.setBackgroundColor(RECORDING)
            quoteText.setTextColor(RECORDING)
            quoteBar.background = rounded(
                if (darkTheme) Color.argb(48, 198, 52, 52) else Color.argb(26, 198, 52, 52),
                4,
            )
        } else {
            quoteAccent.setBackgroundColor(primary)
            quoteText.setTextColor(secondary)
            quoteBar.background = rounded(
                if (darkTheme) Color.rgb(49, 53, 56) else Color.rgb(244, 246, 247),
                4,
            )
        }
    }

    private fun applyTheme(dark: Boolean) {
        darkTheme = dark
        val bar = if (dark) Color.rgb(32, 38, 44) else Color.rgb(236, 236, 234)
        surface = if (dark) Color.rgb(43, 49, 55) else Color.rgb(251, 251, 250)
        val outline = if (dark) Color.rgb(52, 58, 64) else Color.rgb(222, 223, 223)
        onSurface = if (dark) Color.rgb(240, 241, 242) else Color.rgb(29, 32, 35)
        secondary = if (dark) Color.rgb(169, 173, 177) else Color.rgb(107, 114, 128)
        hintColor = if (dark) Color.rgb(151, 158, 163) else Color.rgb(121, 130, 135)
        input.enableUrlColor(if (dark) LINK_DARK else LINK_LIGHT)
        input.setTextColor(onSurface)
        input.setHintTextColor(hintColor)
        inputSurface.background = rounded(surface, 12)
        if (recordingStatus.visibility != View.VISIBLE) action.background = rounded(primary, 24)
        attachmentMenu.background = rounded(if (dark) bar else surface, 14).apply { setStroke(dp(1), outline) }
        updateAttachmentButtonState()
        updateKeyboardButtonState()
        linkAction.setColorFilter(secondary)
        attachmentIcons.forEach {
            it.setColorFilter(brand)
            it.background = rounded(androidx.core.graphics.ColorUtils.setAlphaComponent(brand, 26), 14)
        }
        attachmentLabels.forEach { it.setTextColor(onSurface) }
        keyboard.setColorFilter(secondary)
        emojiGrid.background = rounded(surface, 14)
        recordingStatus.background = rounded(surface, 10)
        recordingClock.setTextColor(onSurface)
        quoteClose.setTextColor(secondary)
        applyQuoteColors()
        if (!voiceCancelArmed) recordingHint.setTextColor(hintColor)
    }

    private fun iconButton(icon: Int, description: String) = ImageButton(activity).apply {
        val button = this
        setImageResource(icon)
        contentDescription = description
        background = rounded(Color.TRANSPARENT, 24)
        setColorFilter(secondary)
        setPadding(dp(12), dp(12), dp(12), dp(12))
        stateListAnimator = android.animation.StateListAnimator().apply {
            addState(
                intArrayOf(android.R.attr.state_pressed),
                android.animation.ObjectAnimator.ofFloat(
                    button,
                    View.TRANSLATION_Z,
                    dp(6).toFloat(),
                ).setDuration(80),
            )
            addState(
                intArrayOf(),
                android.animation.ObjectAnimator.ofFloat(
                    button,
                    View.TRANSLATION_Z,
                    0f,
                ).setDuration(120),
            )
        }
    }

    private fun attachmentOption(icon: Int, label: String, action: () -> Unit) =
        LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), 0, dp(10), 0)
            isFocusable = true
            background = transparentRipple(10)
            contentDescription = label
            val image = ImageView(activity).apply {
                setImageResource(icon)
                setPadding(dp(3), dp(3), dp(3), dp(3))
            }
            val text = TextView(activity).apply {
                this.text = label
                textSize = 14f
                typeface = android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL)
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
            }
            attachmentMenu.minimumWidth = maxOf(attachmentMenu.minimumWidth, dp(74) + text.paint.measureText(label).toInt())
            attachmentIcons += image
            attachmentLabels += text
            addView(image, LinearLayout.LayoutParams(dp(28), dp(28)))
            addView(text, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(10)
            })
            setOnClickListener {
                if (!attachmentMenuOpen || !isInteractiveContext(contextId)) return@setOnClickListener
                closeAttachmentMenu()
                action()
            }
        }

    private fun updateAttachmentButtonState() {
        val fill = if (attachmentMenuOpen) androidx.core.graphics.ColorUtils.blendARGB(surface, brand, 0.16f) else surface
        attach.background = rounded(fill, 20)
        attachSlot.isSelected = attachmentMenuOpen
        attach.setColorFilter(if (attachmentMenuOpen) brand else secondary)
        attach.applySoftShadow(20, if (attachmentMenuOpen) 0f else 2.5f)
    }

    private fun updateKeyboardButtonState() {
        val active = keyboardSurface == KeyboardSurface.EMOJI ||
            keyboardSurface == KeyboardSurface.TO_SYSTEM
        if (active) {
            val tonal = if (darkTheme) Color.rgb(42, 62, 88) else Color.rgb(222, 234, 251)
            keyboard.background = RippleDrawable(
                ColorStateList.valueOf(if (darkTheme) 0x33FFFFFF else 0x16000000),
                rounded(tonal, 22),
                rounded(Color.WHITE, 22),
            )
            keyboard.setColorFilter(primary)
            keyboard.elevation = 0f
        } else {
            keyboard.background = transparentRipple(22)
            keyboard.setColorFilter(secondary)
            keyboard.elevation = dp(5).toFloat()
        }
    }

    private fun View.applySoftShadow(radiusDp: Int, elevationDp: Float) {
        outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
                outline.setRoundRect(0, 0, view.width, view.height, dp(radiusDp).toFloat())
            }
        }
        elevation = elevationDp * density
        outlineAmbientShadowColor =
            if (darkTheme) Color.argb(36, 0, 0, 0) else Color.argb(24, 24, 32, 38)
        outlineSpotShadowColor =
            if (darkTheme) Color.argb(74, 0, 0, 0) else Color.argb(46, 24, 32, 38)
    }

    private fun rounded(color: Int, radiusDp: Int) = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = dp(radiusDp).toFloat()
        setColor(color)
    }

    private fun transparentRipple(radiusDp: Int) = RippleDrawable(
        ColorStateList.valueOf(if (darkTheme) 0x33FFFFFF else 0x16000000),
        null,
        rounded(Color.WHITE, radiusDp),
    )

    private fun keyboardIsOpen() =
        keyboardSurface != KeyboardSurface.CLOSED || imeBottomPx > safeBottomPx + dp(24)

    private enum class KeyboardSurface {
        CLOSED,
        SYSTEM,
        EMOJI,
        TO_SYSTEM,
    }

    companion object {
        private const val MAX_COMPOSER_WIDTH_DP = 800
        private const val COMPOSER_MAX_LINES = 5
        private const val DEFAULT_EMOJI_HEIGHT_DP = 280
        private const val EMOJI_GAP_DP = 8
        private const val IME_HANDOFF_FALLBACK_MS = 420L
        private const val COMPOSER_FLIP_DURATION_MS = 180L
        private val LINK_LIGHT = Color.rgb(21, 101, 192)
        private val LINK_DARK = Color.rgb(100, 181, 246)
        private val RECORDING = Color.rgb(198, 52, 52)
        private val EMOJI = listOf(
            "😀", "😃", "😄", "😁", "😆", "😅", "😂", "🙂",
            "🙃", "😉", "😊", "🥰", "😍", "😘", "😋", "😎",
            "🤗", "🤔", "🫡", "😐", "😑", "😶", "🙄", "😏",
            "😣", "😥", "😮", "🤐", "😯", "😪", "😫", "🥱",
            "😴", "😌", "🤓", "😕", "🫤", "😲", "☹️", "🙁",
            "😖", "😞", "😟", "😤", "😢", "😭", "😦", "😧",
            "🤯", "😬", "😰", "😱", "🥵", "🥶", "😳", "🤪",
            "😵", "🥴", "🤢", "🤮", "🤧", "😷", "🤒", "🤕",
            "👍", "👎", "👏", "🙌", "🤝", "🙏", "💪", "❤️",
        )
    }
}

/** Pure native-composer geometry policy, kept Android-free so handoff invariants can be unit tested. */
internal object NativeComposerGeometry {
    fun barHeight(rowHeight: Int, spacing: Int): Int = rowHeight + 2 * spacing

    fun bottomGap(decorHeightPx: Int, webBottomPx: Int, webOffsetYPx: Int): Int =
        (decorHeightPx - (webOffsetYPx + webBottomPx)).coerceAtLeast(0)

    fun occupiedDevicePx(
        visible: Boolean,
        composerBasePx: Int,
        keyboardHeightPx: Int,
    ): Int =
        if (visible) {
            composerBasePx.coerceAtLeast(0) + keyboardHeightPx.coerceAtLeast(0)
        } else {
            0
        }

    fun toCssPx(devicePx: Int, density: Float): Int {
        if (!density.isFinite() || density <= 0f) return 0
        return Math.round(devicePx.coerceAtLeast(0) / density)
    }

    fun shouldEmit(previousCssPx: Int?, nextCssPx: Int): Boolean =
        previousCssPx != nextCssPx

    fun shouldCompleteHandoffFallback(
        isToSystem: Boolean,
        imeAnimationRunning: Boolean,
        keyboardHeightPx: Int,
        minimumKeyboardHeightPx: Int,
    ): Boolean =
        isToSystem &&
            !imeAnimationRunning &&
            keyboardHeightPx > minimumKeyboardHeightPx
}
