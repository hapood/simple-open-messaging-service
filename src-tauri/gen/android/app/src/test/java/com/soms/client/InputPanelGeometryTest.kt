package com.soms.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class InputPanelGeometryTest {
    @Test fun `safe reservation is subtracted once after frame intersection`() {
        assertEquals(276, InputPanelGeometry.netCoverage(300, 24))
        assertEquals(0, InputPanelGeometry.netCoverage(12, 24))
        assertEquals(0, InputPanelGeometry.netCoverage(24, 24))
        assertEquals(300, InputPanelGeometry.netCoverage(300, 0))
    }

    @Test fun `handoff exposes known target while current remains replacement`() {
        assertEquals(InputPanelGeometry.Sample(280, 280, "settled", false),
            InputPanelGeometry.select(180, 0, "progress", 280, false))
        assertEquals(InputPanelGeometry.Sample(280, 320, "animating", true),
            InputPanelGeometry.select(80, 320, "prepare", 280, true))
        assertEquals(InputPanelGeometry.Sample(280, 340, "animating", true),
            InputPanelGeometry.select(200, 340, "progress", 280, true))
    }

    @Test fun `prepare waits for target and end settles at last actual current`() {
        assertNull(InputPanelGeometry.select(0, null, "prepare", null, false))
        assertNull(InputPanelGeometry.select(0, null, "prepare", 280, true))
        assertEquals(InputPanelGeometry.Sample(0, 300, "animating", true),
            InputPanelGeometry.select(0, 300, "prepare", null, false))
        assertEquals(InputPanelGeometry.Sample(120, 300, "animating", true),
            InputPanelGeometry.select(120, 300, "progress", null, false))
        assertEquals(InputPanelGeometry.Sample(120, 120, "settled", false),
            InputPanelGeometry.select(120, 300, "ended", null, false))
        assertEquals(InputPanelGeometry.Sample(100, 100, "settled", false),
            InputPanelGeometry.select(100, null, "unknown", null, false))
    }
}
