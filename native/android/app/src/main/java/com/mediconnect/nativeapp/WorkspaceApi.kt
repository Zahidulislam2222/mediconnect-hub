package com.mediconnect.nativeapp

import org.json.JSONObject
import org.json.JSONTokener
import java.net.URI
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Values a request may draw on. Subject and profile name come from the verified session, never from input. */
class BindingContext(val identity: Identity, val profileName: String?, val row: JSONObject?, val parent: JSONObject?,
                     val inputs: Map<String, Any>, val paymentMethod: String? = null)

/** A fully resolved request, ready for `NativeApi`. */
data class ResolvedRequest(val service: String, val method: NativeHttpMethod, val path: String,
                           val query: Map<String, String>, val body: JSONObject?)

object WorkspaceBindings {
    private val pathValue = Regex("[A-Za-z0-9_.-]{1,128}")

    /** Returns null when an optional value is absent; throws when a required source is missing. */
    fun resolve(binding: Binding, context: BindingContext): Any? = when (binding) {
        Binding.Subject -> context.identity.subject
        Binding.ProfileName -> context.profileName?.takeIf { it.isNotBlank() } ?: throw IllegalStateException("PROFILE_REQUIRED")
        Binding.PaymentMethod -> context.paymentMethod ?: throw IllegalStateException("PAYMENT_REQUIRED")
        is Binding.Constant -> binding.value
        is Binding.Flag -> binding.value
        is Binding.Format -> binding.template.replace("{subject}", context.identity.subject)
        is Binding.Row -> context.row?.let { WorkspaceRows.text(it, binding.path) }
        is Binding.Parent -> context.parent?.let { WorkspaceRows.text(it, binding.path) } ?: throw IllegalStateException("PARENT_REQUIRED")
        is Binding.Input -> context.inputs[binding.name]
    }

    fun path(template: PathTemplate, context: BindingContext): String = "/" + template.segments.joinToString("/") { segment ->
        when (segment) {
            is String -> segment
            is Binding -> (resolve(segment, context) as? String)?.takeIf { it.matches(pathValue) && it != ".." }
                ?: throw IllegalStateException("PATH_VALUE")
            else -> throw IllegalStateException("PATH_VALUE")
        }
    }

    fun query(values: Map<String, Binding>, context: BindingContext): Map<String, String> =
        values.mapNotNull { (key, binding) -> resolve(binding, context)?.let { key to it.toString() } }.toMap()

    fun body(values: Map<String, Binding>, context: BindingContext): JSONObject = JSONObject().also { body ->
        values.forEach { (key, binding) -> resolve(binding, context)?.let { body.put(key, it) } }
    }

    fun view(view: ViewSpec, context: BindingContext, cursor: String?): ResolvedRequest {
        val query = query(view.query, context).toMutableMap()
        if (cursor != null) query[view.cursor?.param ?: throw IllegalStateException("CURSOR")] = cursor
        return ResolvedRequest(view.service, view.method, path(view.path, context), query, view.body?.let { body(it, context) })
    }

    fun action(action: ActionSpec, context: BindingContext): ResolvedRequest {
        val method = action.method ?: throw IllegalStateException("ACTION")
        return ResolvedRequest(action.service ?: throw IllegalStateException("ACTION"), method,
            path(action.path ?: throw IllegalStateException("ACTION"), context), emptyMap(), action.body?.let { body(it, context) })
    }
}

/** Validates typed form values. Returns parsed values, or the names of invalid fields. */
object WorkspaceInputs {
    private val localFormat = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
    fun initial(inputs: List<InputSpec>): Map<String, String> = inputs.associate { it.name to (it.initial ?: "") }
    fun parse(inputs: List<InputSpec>, values: Map<String, String>, zone: ZoneId): Pair<Map<String, Any>, Set<String>> {
        val parsed = mutableMapOf<String, Any>(); val invalid = mutableSetOf<String>()
        for (input in inputs) {
            val raw = values[input.name].orEmpty().trim()
            if (raw.isEmpty()) { if (input.required) invalid += input.name; continue }
            val value: Any? = when {
                raw.length < input.minLength || raw.length > input.maxLength -> null
                input.pattern != null && !input.pattern.matches(raw) -> null
                input.kind == InputKind.CHOICE -> raw.takeIf { it in input.choices }
                input.kind == InputKind.NUMBER -> raw.toBigDecimalOrNull()
                input.kind == InputKind.DATETIME -> runCatching { LocalDateTime.parse(raw, localFormat).atZone(zone).toInstant().toString() }.getOrNull()
                raw.any { it.isISOControl() && it != '\n' } -> null
                input.kind == InputKind.TEXT && raw.contains('\n') -> null
                else -> raw
            }
            if (value == null) invalid += input.name else parsed[input.name] = value
        }
        return parsed to invalid
    }
}

/** Transport for workspace views and actions; all calls go through `NativeApi`. */
interface WorkspaceGateway {
    suspend fun load(identity: Identity, request: ResolvedRequest): String
    suspend fun perform(identity: Identity, request: ResolvedRequest): JSONObject
}

class WorkspaceApi(private val transport: NativeApi) : WorkspaceGateway {
    override suspend fun load(identity: Identity, request: ResolvedRequest): String =
        transport.request(identity, request.service, request.path, request.query, request.body, request.method)

    override suspend fun perform(identity: Identity, request: ResolvedRequest): JSONObject {
        val text = transport.request(identity, request.service, request.path, request.query, request.body, request.method)
        if (text.isBlank()) return JSONObject()
        return JSONTokener(text).nextValue() as? JSONObject ?: JSONObject()
    }
}

object SafeLinks {
    /** Only absolute HTTPS links with a host and no credentials may leave the app. */
    fun https(value: String?): String? {
        if (value == null || value.length > 4096) return null
        val uri = runCatching { URI(value) }.getOrNull() ?: return null
        return value.takeIf { uri.scheme.equals("https", true) && !uri.host.isNullOrBlank() && uri.rawUserInfo == null }
    }
}

/** True once the identity has expired; workspace calls must not start after this point. */
fun Identity.expired(now: Instant = Instant.now()) = !expiresAt.isAfter(now)
