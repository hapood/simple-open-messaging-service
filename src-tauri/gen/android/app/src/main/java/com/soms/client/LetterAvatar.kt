package com.soms.client

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface

/**
 * Renders an initial-letter avatar bitmap — a rounded-square (rx 20%, matching the in-app avatar shape)
 * with a Rust-decided tile color + a white bold initial. The fallback when a user/group has NO avatar image:
 * used by call notifications. Message notifications use the app logo when no cached avatar is available.
 *
 * Thin renderer only: the tile COLOR is Rust policy (letter_avatar.rs in the shared crate), keyed off the
 * resolved identity coordinate exactly like the in-app avatar — the same palette + color-key hash, so a
 * notification tile paints the same color the in-app avatar would for that peer. Kotlin receives the color
 * inline with the call snapshot facts (peerAvatarTile) and never computes palette selection itself.
 */
object LetterAvatar {
    /** px — large enough for the notification's Person icon / large icon (downscaled crisply). */
    private const val SIZE = 192

    /** Defensive default when a snapshot arrives without a valid tile color (older snapshot shape). */
    private const val FALLBACK_TILE = "#455A64"

    /** Render a SIZE×SIZE rounded-square: a solid tile background + a centered white bold
     *  initial from [name]. `ctx` reserved for future font/density work (unused now). */
    fun render(@Suppress("UNUSED_PARAMETER") ctx: Context, name: String, tileColor: String): Bitmap {
        // Mirror the in-app avatar key derivation: trim, then '?' on empty — the initial keys off the
        // same trimmed name the in-app avatar uses.
        val key = name.trim().ifEmpty { "?" }
        val bmp = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val radius = SIZE * 0.20f
        val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = parseTile(tileColor) }
        canvas.drawRoundRect(RectF(0f, 0f, SIZE.toFloat(), SIZE.toFloat()), radius, radius, bg)
        val initial = key.firstOrNull()?.uppercaseChar()?.toString() ?: "?"
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = SIZE * 0.5f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
        }
        // Vertically center the glyph (the ascent/descent midpoint).
        val baseline = SIZE / 2f - (text.descent() + text.ascent()) / 2f
        canvas.drawText(initial, SIZE / 2f, baseline, text)
        return bmp
    }

    /** `#RRGGBB` from Rust's letter_avatar palette; anything malformed falls back, never crashes a call path. */
    private fun parseTile(tileColor: String): Int =
        runCatching { Color.parseColor(tileColor) }.getOrDefault(Color.parseColor(FALLBACK_TILE))
}
