package com.soms.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeComposerGeometryTest {
    @Test
    fun `context must be a full UUID and retains its exact wire spelling`() {
        val id = "68F78683-88FA-47FC-966C-D35D1438CFB8"
        assertEquals(id, composerUuid(id))
        assertEquals(null, composerUuid(42L))
        assertEquals(null, composerUuid("1-2-3-4-5"))
        assertEquals(null, composerUuid(id.replace('F', 'Z')))
    }

    @Test
    fun `freeform caption is not counted as a bottom gap`() {
        assertEquals(0, NativeComposerGeometry.bottomGap(1477, 1364, 113))
        assertEquals(0, NativeComposerGeometry.bottomGap(1364, 1364, 0))
        assertEquals(100, NativeComposerGeometry.bottomGap(1477, 1264, 113))
        assertEquals(0, NativeComposerGeometry.bottomGap(1477, 1400, 113))
    }

    @Test
    fun `emoji and system surfaces report the same total for the same keyboard height`() {
        val emoji = NativeComposerGeometry.occupiedDevicePx(
            visible = true,
            composerBasePx = 147,
            keyboardHeightPx = 781,
        )
        val system = NativeComposerGeometry.occupiedDevicePx(
            visible = true,
            composerBasePx = 147,
            keyboardHeightPx = 781,
        )

        assertEquals(928, emoji)
        assertEquals(emoji, system)
    }

    @Test
    fun `bar reserves only row and symmetric spacing without the safe area`() {
        assertEquals(64, NativeComposerGeometry.barHeight(rowHeight = 48, spacing = 8))
        assertEquals(148, NativeComposerGeometry.barHeight(rowHeight = 132, spacing = 8))
    }

    @Test
    fun `hidden composer reports zero occupation`() {
        assertEquals(
            0,
            NativeComposerGeometry.occupiedDevicePx(
                visible = false,
                composerBasePx = 147,
                keyboardHeightPx = 781,
            ),
        )
    }

    @Test
    fun `device height is rounded once into CSS pixels`() {
        assertEquals(354, NativeComposerGeometry.toCssPx(928, 2.62f))
        assertEquals(0, NativeComposerGeometry.toCssPx(928, 0f))
    }

    @Test
    fun `only changed final heights are emitted`() {
        assertTrue(NativeComposerGeometry.shouldEmit(null, 354))
        assertFalse(NativeComposerGeometry.shouldEmit(354, 354))
        assertTrue(NativeComposerGeometry.shouldEmit(354, 56))
    }

    @Test
    fun `handoff timeout never competes with a running IME animation`() {
        assertFalse(
            NativeComposerGeometry.shouldCompleteHandoffFallback(
                isToSystem = true,
                imeAnimationRunning = true,
                keyboardHeightPx = 831,
                minimumKeyboardHeightPx = 200,
            ),
        )
    }

    @Test
    fun `handoff timeout completes only when callbacks are absent and IME is visible`() {
        assertTrue(
            NativeComposerGeometry.shouldCompleteHandoffFallback(
                isToSystem = true,
                imeAnimationRunning = false,
                keyboardHeightPx = 831,
                minimumKeyboardHeightPx = 200,
            ),
        )
        assertFalse(
            NativeComposerGeometry.shouldCompleteHandoffFallback(
                isToSystem = true,
                imeAnimationRunning = false,
                keyboardHeightPx = 0,
                minimumKeyboardHeightPx = 200,
            ),
        )
        assertFalse(
            NativeComposerGeometry.shouldCompleteHandoffFallback(
                isToSystem = false,
                imeAnimationRunning = false,
                keyboardHeightPx = 831,
                minimumKeyboardHeightPx = 200,
            ),
        )
    }
}
