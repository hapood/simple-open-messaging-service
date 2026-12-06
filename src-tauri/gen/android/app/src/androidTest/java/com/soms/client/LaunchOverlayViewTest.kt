package com.soms.client

import android.view.View
import kotlin.math.roundToInt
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
    fun logoStaysCenteredAtNinetySixDp() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            val overlay = LaunchOverlayView(context, dark = false)
            overlay.measure(
                View.MeasureSpec.makeMeasureSpec(1080, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(2400, View.MeasureSpec.EXACTLY),
            )
            overlay.layout(0, 0, 1080, 2400)
            val size = (96 * context.resources.displayMetrics.density).roundToInt()
            assertEquals(size, overlay.logo.width)
            assertEquals(size, overlay.logo.height)
            assertEquals((1080 - size) / 2, overlay.logo.left)
            assertEquals((2400 - size) / 2, overlay.logo.top)
        }
    }
}
