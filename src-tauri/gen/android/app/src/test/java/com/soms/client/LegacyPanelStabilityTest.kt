package com.soms.client

import org.junit.Assert.assertEquals
import org.junit.Test

class LegacyPanelStabilityTest {
    private class Clock {
        data class Job(val due: Long, val callback: () -> Unit, var cancelled: Boolean = false)
        var now = 0L
        val jobs = mutableListOf<Job>()
        fun schedule(delay: Long, callback: () -> Unit): () -> Unit {
            val job = Job(now + delay, callback)
            jobs.add(job)
            return { job.cancelled = true }
        }
        fun advance(delta: Long) {
            now += delta
            val ready = jobs.filter { it.due <= now }
            jobs.removeAll(ready.toSet())
            ready.filterNot { it.cancelled }.forEach { it.callback() }
        }
    }

    @Test fun `equal samples do not postpone completion and settled does not spam`() {
        val clock = Clock()
        var completions = 0
        val source = LegacyPanelStability(clock::schedule) { completions += 1 }
        assertEquals("animating", source.observe(100))
        clock.advance(99)
        assertEquals(0, completions)
        assertEquals("animating", source.observe(100))
        clock.advance(1)
        assertEquals(1, completions)
        assertEquals("settled", source.observe(100))
        clock.advance(1000)
        assertEquals(1, completions)
    }

    @Test fun `changed measurement resets quiet time and fences even a dequeued old callback`() {
        val clock = Clock()
        var completions = 0
        val source = LegacyPanelStability(clock::schedule) { completions += 1 }
        source.observe(100)
        val stale = clock.jobs.single().callback
        clock.advance(99)
        source.observe(120)
        stale()
        clock.advance(1)
        assertEquals(0, completions)
        clock.advance(99)
        assertEquals(1, completions)
    }

    @Test fun `replacement invalidation and disposal suppress old completions`() {
        val clock = Clock()
        var completions = 0
        val source = LegacyPanelStability(clock::schedule) { completions += 1 }
        source.observe(100)
        val old = clock.jobs.single().callback
        source.invalidate()
        old()
        clock.advance(100)
        assertEquals(0, completions)
        source.observe(200)
        val pending = clock.jobs.single().callback
        source.dispose()
        pending()
        clock.advance(100)
        source.observe(300)
        assertEquals(0, completions)
        assertEquals(0, clock.jobs.size)
    }
}
