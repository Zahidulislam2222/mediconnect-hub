package com.mediconnect.nativeapp

import java.util.UUID

/** One launcher request at a time. Only the non-sensitive pending flag survives recreation. */
class ExportPickerRequest {
    var pending = false
        private set
    var ticket: UUID? = null
        private set
    /** Restores after recreation; [retained] is the ticket still held by a surviving model, if any. */
    fun restorePending(value: Boolean, retained: UUID? = null) { pending = value; ticket = if (value) retained else null }
    fun begin(select: () -> UUID?): UUID? {
        if (pending) return null
        val selected = select() ?: return null
        pending = true; ticket = selected
        return selected
    }
    fun finish(): UUID? {
        val selected = ticket
        pending = false; ticket = null
        return selected
    }
    companion object { const val savedStateKey = "export-picker-pending" }
}
