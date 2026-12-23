package com.mediconnect.nativeapp

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.math.BigDecimal
import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Currency
import java.util.Locale

/** One decoded server row. `key` is stable for list rendering; `data` is never shown except through declared fields. */
class WorkspaceRow(val key: String, val data: JSONObject)
/** [incomplete]: the server itself says it could not read everything. */
data class WorkspacePage(val rows: List<WorkspaceRow>, val cursor: String?, val truncated: Boolean, val incomplete: Boolean = false)

object WorkspaceRows {
    /** Reads the first present alternative of a dotted path; arrays and objects are not text. */
    fun value(row: JSONObject, path: FieldPath): Any? {
        for (option in path.alternatives) {
            var current: Any? = row
            for (segment in option) {
                current = (current as? JSONObject)?.takeIf { it.has(segment) && !it.isNull(segment) }?.get(segment)
                if (current == null) break
            }
            if (current != null && !(current is String && current.isBlank())) return current
        }
        return null
    }

    fun text(row: JSONObject, path: FieldPath): String? = when (val value = value(row, path)) {
        is String -> value.trim()
        is Number, is Boolean -> value.toString()
        else -> null
    }

    fun decode(body: String, view: ViewSpec, subject: String, maxRows: Int, offset: Int = 0): WorkspacePage {
        val source = JSONTokener(body).nextValue()
        val rows: List<JSONObject>
        var cursor: String? = null
        when (view.shape) {
            ViewShape.OBJECT -> {
                require(source is JSONObject)
                val item = view.objectKeys.firstNotNullOfOrNull { key -> source.optJSONObject(key) } ?: source
                rows = listOf(item)
            }
            ViewShape.LIST -> {
                val array: JSONArray = when (source) {
                    is JSONArray -> source
                    is JSONObject -> view.listKeys.firstNotNullOfOrNull { source.optJSONArray(it) } ?: throw ApiFailure()
                    else -> throw ApiFailure()
                }
                rows = (0 until array.length()).map { index -> array.get(index) as? JSONObject ?: throw ApiFailure() }
                val next = (source as? JSONObject)?.let { root -> view.cursor?.let { root.opt(it.responseKey) } }
                cursor = when (next) {
                    is JSONObject -> next.takeIf { it.length() > 0 }?.toString()
                    is String -> next.takeIf { it.isNotBlank() }
                    else -> null
                }
            }
        }
        view.owner?.let { owner -> rows.forEach { row -> if (text(row, owner) != subject) throw ApiFailure(403) } }
        // Views without an id are never paged (the catalog requires an id with a cursor); the offset keeps keys unique anyway.
        val keyed = rows.mapIndexed { index, row -> WorkspaceRow(view.idPath?.let { text(row, it) } ?: "row-${offset + index}", row) }
        val unique = if (view.distinct) keyed.distinctBy { it.key } else keyed
        if (!view.distinct && view.idPath != null) require(unique.map { it.key }.toSet().size == unique.size)
        val incomplete = view.complete?.let { path -> (source as? JSONObject)?.let { value(it, path) } } == false
        return WorkspacePage(unique.take(maxRows), cursor, unique.size > maxRows, incomplete)
    }
}

/** Display formatting for declared fields. Server text is shown as plain text only. */
class WorkspaceFormatter(private val locale: Locale, private val zone: ZoneId, private val currency: Currency,
                         private val yes: String, private val no: String) {
    fun format(value: Any?, format: FieldFormat): String? = when (value) {
        null -> null
        is JSONObject -> if (format == FieldFormat.MAP) map(value) else null
        is JSONArray -> null
        else -> when (format) {
            FieldFormat.TEXT, FieldFormat.STATUS -> value.toString().trim().take(MAX_TEXT)
            FieldFormat.BOOLEAN -> when (value) { true, "true" -> yes; false, "false" -> no; else -> null }
            FieldFormat.NUMBER -> number(value)?.let { NumberFormat.getNumberInstance(locale).format(it) }
            FieldFormat.MONEY -> number(value)?.let { NumberFormat.getCurrencyInstance(locale).also { f -> f.currency = currency }.format(it) }
            FieldFormat.DATETIME -> instant(value)?.atZone(zone)?.format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM).withLocale(locale))
                ?: (value as? String)?.let { runCatching { LocalDate.parse(it).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale)) }.getOrNull() }
            FieldFormat.MAP -> null
        }
    }

    private fun map(value: JSONObject): String? = value.keys().asSequence().sorted().take(MAX_MAP_ENTRIES).mapNotNull { key ->
        val entry = value.opt(key)
        if (entry is String || entry is Number || entry is Boolean) "$key: $entry" else null
    }.joinToString("\n").takeIf { it.isNotEmpty() }

    companion object {
        private const val MAX_TEXT = 2000
        private const val MAX_MAP_ENTRIES = 20
        fun number(value: Any): BigDecimal? = when (value) {
            is Number -> runCatching { BigDecimal(value.toString()) }.getOrNull()
            is String -> runCatching { BigDecimal(value.trim()) }.getOrNull()
            else -> null
        }
        fun instant(value: Any): Instant? = when (value) {
            is Number -> value.toLong().let { if (it > 100_000_000_000L) Instant.ofEpochMilli(it) else Instant.ofEpochSecond(it) }
            is String -> runCatching { Instant.parse(value) }.getOrNull() ?: runCatching { OffsetDateTime.parse(value).toInstant() }.getOrNull()
            else -> null
        }
    }
}
