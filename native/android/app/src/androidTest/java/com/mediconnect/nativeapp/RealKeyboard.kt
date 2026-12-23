package com.mediconnect.nativeapp

import android.os.SystemClock
import android.view.View
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * Shows the real system keyboard for tests that check the layout around it.
 *
 * The keyboard is a separate process and attaches only to the window that has focus. A cold emulator needs far longer
 * than the usual 5 s for both, and a "not responding" dialog of the system can hold the focus: that is reported as such,
 * because no waiting time makes the keyboard appear then.
 */
object RealKeyboard {
    private const val WAIT_MS = 30_000L
    private const val REPEAT_REQUEST_MS = 1_000L

    fun visible(view: View): Boolean = ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) == true

    fun show(compose: ComposeTestRule, view: () -> View, request: () -> Unit) {
        await(compose, "The app window never got focus, so no keyboard can attach. Another window covers it (see dumpsys window mCurrentFocus).") {
            view().hasWindowFocus()
        }
        var requested = -REPEAT_REQUEST_MS
        await(compose, "The app window has focus but the system keyboard did not appear within $WAIT_MS ms.") {
            visible(view()).also { shown ->
                val now = SystemClock.uptimeMillis()
                // A request made before the input connection is served is dropped by the system, so it is repeated.
                if (!shown && now - requested >= REPEAT_REQUEST_MS) { requested = now; request() }
            }
        }
    }

    private fun await(compose: ComposeTestRule, failure: String, condition: () -> Boolean) {
        try { compose.waitUntil(WAIT_MS) { compose.runOnUiThread(condition) } }
        catch (timeout: ComposeTimeoutException) { throw AssertionError(failure, timeout) }
    }
}
