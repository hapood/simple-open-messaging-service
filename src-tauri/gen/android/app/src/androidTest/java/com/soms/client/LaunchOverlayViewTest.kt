package com.soms.client

import android.graphics.Rect
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LaunchOverlayViewTest {
    @Test
    fun recoveryKeepsOpaqueSurfaceAndHidesLogo() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            val overlay = LaunchOverlayView(context, dark = false)
            overlay.showRecovery()
            assertEquals(View.INVISIBLE, overlay.logo.visibility)
            assertEquals(View.VISIBLE, overlay.status.visibility)
        }
    }

    @Test
    fun slowRecoveryShowsRetryButtonAndInvokesCallbackOnce() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            val overlay = LaunchOverlayView(context, dark = true)
            var retries = 0
            overlay.showSlowRecovery { retries++ }
            assertEquals(View.VISIBLE, overlay.status.visibility)
            assertEquals(View.VISIBLE, overlay.retry.visibility)
            overlay.retry.performClick()
            assertEquals(1, retries)
            assertTrue(!overlay.retry.isEnabled)
        }
    }

    @Test
    fun alignSystemIconPositionsLogoAtCapturedBounds() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            val overlay = LaunchOverlayView(context, dark = false)
            val bounds = Rect(120, 340, 408, 628)
            overlay.alignSystemIcon(bounds)
            overlay.measure(
                View.MeasureSpec.makeMeasureSpec(1080, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(2400, View.MeasureSpec.EXACTLY),
            )
            overlay.layout(0, 0, 1080, 2400)
            assertEquals(bounds.left, overlay.logo.left)
            assertEquals(bounds.top, overlay.logo.top)
            assertEquals(bounds.right, overlay.logo.right)
            assertEquals(bounds.bottom, overlay.logo.bottom)
        }
    }
}
