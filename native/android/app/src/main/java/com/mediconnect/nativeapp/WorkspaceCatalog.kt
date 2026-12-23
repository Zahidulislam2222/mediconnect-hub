package com.mediconnect.nativeapp

import org.json.JSONArray
import org.json.JSONObject

/**
 * Parsed form of `native/shared/mobile-workspace-android.json`: the role destinations that mirror the web routes.
 * Every value is validated at load, so a malformed contract stops the workspace instead of building requests.
 */
enum class DestinationKind { VIEWS, BOOKING, CONSULTATION, SYMPTOMS, SCAN, MESSAGES, SETTINGS, LIBRARY }
enum class ViewShape { LIST, OBJECT }
enum class FieldFormat { TEXT, DATETIME, MONEY, NUMBER, STATUS, BOOLEAN, MAP }
enum class InputKind { TEXT, MULTILINE, NUMBER, CHOICE, DATETIME }
enum class ActionKind { REQUEST, OPEN, OPEN_URL, PAYMENT }

/** Where a request value comes from. Values from the session are never typed by the user. */
sealed interface Binding {
    data object Subject : Binding
    data object ProfileName : Binding
    data object PaymentMethod : Binding
    data class Constant(val value: String) : Binding
    data class Flag(val value: Boolean) : Binding
    data class Format(val template: String) : Binding
    data class Row(val path: FieldPath) : Binding
    data class Parent(val path: FieldPath) : Binding
    data class Input(val name: String) : Binding

    companion object {
        private val name = Regex("[A-Za-z][A-Za-z0-9]{0,63}")
        fun parse(value: String): Binding = when {
            value == "\$subject" -> Subject
            value == "\$profileName" -> ProfileName
            value == "\$paymentMethod" -> PaymentMethod
            value.startsWith("const:") -> Constant(value.removePrefix("const:").also {
                require(it.matches(Regex("[A-Za-z0-9_ .-]{1,64}"))) })
            value == "bool:true" -> Flag(true)
            value == "bool:false" -> Flag(false)
            value.startsWith("fmt:") -> Format(value.removePrefix("fmt:").also {
                require(it.matches(Regex("[A-Za-z0-9#_-]*\\{subject\\}[A-Za-z0-9#_-]*"))) })
            value.startsWith("row:") -> Row(FieldPath.parse(value.removePrefix("row:")))
            value.startsWith("parent:") -> Parent(FieldPath.parse(value.removePrefix("parent:")))
            value.startsWith("input:") -> Input(value.removePrefix("input:").also { require(it.matches(name)) })
            else -> throw IllegalArgumentException("Invalid binding")
        }
    }
}

/** A dotted JSON path with `|` alternatives, for example `timeSlot|resource.start`. */
data class FieldPath(val alternatives: List<List<String>>) {
    companion object {
        private val segment = Regex("[A-Za-z_][A-Za-z0-9_]{0,63}")
        fun parse(value: String): FieldPath {
            val alternatives = value.split('|').map { option ->
                option.split('.').also { parts -> require(parts.isNotEmpty() && parts.all { it.matches(segment) }) }
            }
            require(alternatives.isNotEmpty() && alternatives.size <= 4)
            return FieldPath(alternatives)
        }
    }
}

data class FieldSpec(val path: FieldPath, val label: String, val format: FieldFormat)
data class InputSpec(val name: String, val kind: InputKind, val required: Boolean, val minLength: Int, val maxLength: Int,
                     val pattern: Regex?, val choices: List<String>, val initial: String?)
data class CursorSpec(val responseKey: String, val param: String)
/** One rule about a row: the value is one of `in`, none of `notIn`, or the field is `absent`. */
data class Condition(val path: FieldPath, val allowed: Set<String>?, val excluded: Set<String>?, val absent: Boolean = false) {
    fun matches(row: JSONObject): Boolean {
        if (absent) return WorkspaceRows.value(row, path) == null
        val value = WorkspaceRows.text(row, path) ?: return allowed == null
        return (allowed == null || value in allowed) && (excluded == null || value !in excluded)
    }
}

/** A path template: literal segments plus `{subject}`, `{row:...}` or `{input:...}` placeholders. */
data class PathTemplate(val segments: List<Any>) {
    companion object {
        private val literal = Regex("[A-Za-z0-9_.-]{1,64}")
        fun parse(value: String): PathTemplate {
            require(value.startsWith('/') && !value.endsWith('/') && !value.contains("//"))
            return PathTemplate(value.removePrefix("/").split('/').map { part ->
                if (part.startsWith('{') && part.endsWith('}')) {
                    val inner = part.substring(1, part.length - 1)
                    Binding.parse(if (inner == "subject") "\$subject" else inner).also {
                        require(it is Binding.Subject || it is Binding.Row || it is Binding.Input || it is Binding.Parent)
                    }
                } else part.also { require(it.matches(literal) && it != "..") }
            })
        }
    }
}

data class ViewSpec(
    val id: String, val service: String, val method: NativeHttpMethod, val path: PathTemplate,
    val query: Map<String, Binding>, val body: Map<String, Binding>?, val shape: ViewShape,
    val listKeys: List<String>, val objectKeys: List<String>, val owner: FieldPath?, val idPath: FieldPath?,
    val title: FieldPath?, val fields: List<FieldSpec>, val cursor: CursorSpec?, val inputs: List<InputSpec>,
    val rowActions: List<String>, val viewActions: List<String>, val notFoundIsEmpty: Boolean, val distinct: Boolean,
    val manualOnly: Boolean,
    /** Root field that is false when the server could not read everything this view asks for. */
    val complete: FieldPath? = null,
)

data class ActionSpec(
    val id: String, val kind: ActionKind, val service: String?, val method: NativeHttpMethod?, val path: PathTemplate?,
    val body: Map<String, Binding>?, val inputs: List<InputSpec>, val confirm: Boolean, val destructive: Boolean,
    val conditions: List<Condition>, val result: List<FieldSpec>, val view: String?, val urlPath: FieldPath?,
    /** View that lists the changed resource; reloaded to confirm the write (default: the view the action ran from). */
    val confirmView: String? = null,
    /** Copy keys for refusals this route sends without a code, by HTTP status. */
    val answers: Map<Int, String> = emptyMap(),
) {
    /** True when every declared condition holds for the row. */
    fun appliesTo(row: JSONObject) = conditions.all { it.matches(row) }
}

data class Destination(val id: String, val route: String, val roles: Set<Role>, val kind: DestinationKind, val views: List<String>)

data class BookingContract(val doctorsService: String, val doctorsPath: String, val doctorListKeys: List<String>,
                           val schedulePath: PathTemplate, val availabilityService: String, val availabilityPath: String,
                           val availabilityListKeys: List<String>, val bookPath: String, val slotMinutes: Int,
                           val maxAvailabilityPages: Int, val horizonDays: Int, val inactiveStatuses: Set<String>, val limits: DisplayLimits)
data class MessagingContract(val counterpartService: String, val counterpartPath: String, val counterpartListKeys: List<String>,
                             val historyService: String, val historyPath: String, val sendPath: String, val sendType: String,
                             val maxMessageLength: Int, val refreshSeconds: Int, val limits: DisplayLimits)
data class EndpointContract(val service: String, val path: String, val maxLength: Int, val limits: DisplayLimits)
/** Display bounds for server text (contract `limits`); nothing longer is kept in memory or shown. */
data class DisplayLimits(val text: Int, val name: Int, val result: Int, val history: Int, val turns: Int, val fee: Int)
data class AvatarContract(val maxBytes: Int, val mimeTypes: Set<String>, val keyPrefix: String, val fileName: String,
                          val tagging: String, val profileField: String)

class WorkspaceCatalog(source: JSONObject) {
    val maxPages = source.positive("maxPages")
    val maxRows = source.positive("maxRows")
    val limits = source.getJSONObject("limits").let { row ->
        DisplayLimits(row.positive("text"), row.positive("name"), row.positive("result"), row.positive("history"), row.positive("turns"), row.positive("fee"))
    }
    val currency: java.util.Currency = java.util.Currency.getInstance(source.getString("currency"))
    val views: Map<String, ViewSpec>
    val actions: Map<String, ActionSpec>
    val destinations: List<Destination>
    val booking: BookingContract
    val messaging: MessagingContract
    val assistant: EndpointContract
    val symptoms: EndpointContract
    val symptomRisks: Set<String>
    val erasure: EndpointContract
    val avatar: AvatarContract
    /** Copy key for each refusal code the services send. */
    val answers: Map<String, String> = source.answers("answers") { it.also { code -> require(code.matches(CODE)) } }
    /** Copy key for each payment state that is neither a success nor an unknown outcome. */
    val paymentStates: Map<String, String> = source.answers("paymentStates") { it.also { state -> require(state.matches(Regex("[a-z_]{1,64}"))) } }

    init {
        require(source.getInt("schemaVersion") == 1)
        actions = source.getJSONObject("actions").let { rows -> rows.keys().asSequence().associateWith { action(it, rows.getJSONObject(it)) } }
        views = source.getJSONObject("views").let { rows -> rows.keys().asSequence().associateWith { view(it, rows.getJSONObject(it)) } }
        destinations = source.getJSONArray("destinations").objects().map { row ->
            Destination(row.id("id"), row.getString("route").also { require(it.matches(Regex("/[A-Za-z0-9/-]+"))) },
                row.getJSONArray("roles").strings().map(Role::from).toSet().also { require(it.isNotEmpty()) },
                DestinationKind.valueOf(row.getString("kind").uppercase()),
                row.getJSONArray("views").strings().onEach { require(it in views) })
        }
        require(destinations.map { it.id }.toSet().size == destinations.size)
        require(destinations.map { it.route }.toSet().size == destinations.size)
        views.values.forEach { view -> (view.rowActions + view.viewActions).forEach { require(it in actions) } }
        actions.values.forEach { action -> if (action.kind == ActionKind.OPEN) require(action.view in views) }
        actions.values.forEach { action -> action.confirmView?.let { require(it in views && !views.getValue(it).manualOnly) } }
        // Rows of a paged view need a stable id, or pages could not be merged without losing rows.
        views.values.forEach { view -> if (view.cursor != null) require(view.idPath != null) { "paged view ${view.id} needs an id" } }
        booking = source.getJSONObject("booking").let { row ->
            BookingContract(row.service("doctorsService"), row.path("doctorsPath"), row.getJSONArray("doctorListKeys").strings(),
                PathTemplate.parse(row.getString("schedulePath").replace("{doctorId}", "{row:doctorId}")),
                row.service("availabilityService"), row.path("availabilityPath"), row.getJSONArray("availabilityListKeys").strings(),
                row.path("bookPath"), row.positive("slotMinutes").also { require(it in 5..240) }, row.positive("maxAvailabilityPages"),
                row.positive("horizonDays").also { require(it <= 60) }, row.getJSONArray("inactiveStatuses").strings().toSet(), limits)
        }
        messaging = source.getJSONObject("messaging").let { row ->
            MessagingContract(row.service("counterpartService"), row.path("counterpartPath"), row.getJSONArray("counterpartListKeys").strings(),
                row.service("historyService"), row.path("historyPath"), row.path("sendPath"), row.id("sendType"),
                row.positive("maxMessageLength"), row.positive("refreshSeconds").also { require(it >= 5) }, limits)
        }
        assistant = source.getJSONObject("assistant").let { EndpointContract(it.service("service"), it.path("path"), it.positive("maxMessageLength"), limits) }
        symptoms = source.getJSONObject("symptoms").let { EndpointContract(it.service("service"), it.path("path"), it.positive("maxTextLength"), limits) }
        symptomRisks = source.getJSONObject("symptoms").getJSONArray("risks").strings().toSet().also { require(it.isNotEmpty()) }
        erasure = source.getJSONObject("erasure").let { EndpointContract(it.service("service"), it.path("path"), 1, limits) }
        avatar = source.getJSONObject("avatar").let { row ->
            AvatarContract(row.positive("maxBytes"), row.getJSONArray("mimeTypes").strings().toSet().also {
                require(it.isNotEmpty() && it.all { type -> type in setOf("image/jpeg", "image/png") }) },
                row.id("keyPrefix"), row.getString("fileName").also { require(it.matches(Regex("[a-z_]{1,64}"))) },
                row.getString("tagging").also { require(it.matches(Regex("[A-Za-z]+=[A-Za-z]+"))) }, row.id("profileField"))
        }
    }

    /** Every service a request can name; checked against the deployment configuration at startup. */
    val services: Set<String> get() = (views.values.map { it.service } + actions.values.mapNotNull { it.service } +
        listOf(booking.doctorsService, booking.availabilityService, messaging.counterpartService, messaging.historyService,
            assistant.service, symptoms.service, erasure.service)).toSet()

    /** The copy key for a refused request: by its code, else by what [action] declares for the status. */
    fun answer(failure: ApiFailure, action: ActionSpec? = null): String? = answers[failure.code] ?: action?.answers?.get(failure.status)

    fun destinationsFor(role: Role): List<Destination> = destinations.filter { role in it.roles }

    private fun view(id: String, row: JSONObject): ViewSpec {
        val method = NativeHttpMethod.valueOf(row.getString("method"))
        require(method == NativeHttpMethod.GET || method == NativeHttpMethod.POST)
        val body = row.optJSONObject("body")?.bindings()
        require((method == NativeHttpMethod.POST) == (body != null))
        val shape = ViewShape.valueOf(row.getString("shape").uppercase())
        return ViewSpec(id.also { require(it.matches(ID)) }, row.service("service"), method, PathTemplate.parse(row.getString("path")),
            row.optJSONObject("query")?.bindings() ?: emptyMap(), body, shape,
            row.optJSONArray("listKeys")?.strings() ?: emptyList(), row.optJSONArray("objectKeys")?.strings() ?: emptyList(),
            row.optPath("owner"), row.optPath("id"), row.optPath("title"), row.fields("fields"),
            row.optJSONObject("cursor")?.let { CursorSpec(it.id("response"), it.getString("param").also { p -> require(p.matches(PARAM)) }) },
            row.inputs(), row.optJSONArray("rowActions")?.strings() ?: emptyList(), row.optJSONArray("viewActions")?.strings() ?: emptyList(),
            row.optBoolean("notFoundIsEmpty", false), row.optBoolean("distinct", false), row.optBoolean("manualOnly", false), row.optPath("complete"))
            .also { require(shape == ViewShape.LIST || it.cursor == null) }
    }

    private fun action(id: String, row: JSONObject): ActionSpec {
        val kind = when (row.getString("kind")) {
            "request" -> ActionKind.REQUEST; "open" -> ActionKind.OPEN; "openUrl" -> ActionKind.OPEN_URL
            "payment" -> ActionKind.PAYMENT; else -> throw IllegalArgumentException("Invalid action kind")
        }
        val conditions = (if (row.has("when")) row.getJSONArray("when").objects() else emptyList()).map { rule ->
            Condition(FieldPath.parse(rule.getString("path")), rule.optJSONArray("in")?.strings()?.toSet(),
                rule.optJSONArray("notIn")?.strings()?.toSet(), rule.optBoolean("absent", false))
                .also { require(listOf(it.allowed != null, it.excluded != null, it.absent).count { set -> set } == 1) }
        }
        if (kind == ActionKind.OPEN) return ActionSpec(id, kind, null, null, null, null, emptyList(), false, false, conditions,
            emptyList(), row.id("view"), null)
        val method = NativeHttpMethod.valueOf(row.getString("method"))
        val body = row.optJSONObject("body")?.bindings()
        when (method) {
            NativeHttpMethod.GET, NativeHttpMethod.DELETE -> require(body == null)
            NativeHttpMethod.POST, NativeHttpMethod.PUT -> require(body != null)
        }
        require((kind == ActionKind.OPEN_URL) == (method == NativeHttpMethod.GET))
        require(kind != ActionKind.PAYMENT || body?.values?.contains(Binding.PaymentMethod) == true)
        require(kind == ActionKind.PAYMENT || body?.values?.contains(Binding.PaymentMethod) != true)
        val inputs = row.inputs()
        val bound = (body?.values.orEmpty() + PathTemplate.parse(row.getString("path")).segments.filterIsInstance<Binding>())
            .filterIsInstance<Binding.Input>().map { it.name }.toSet()
        require(bound == inputs.map { it.name }.toSet())
        return ActionSpec(id.also { require(it.matches(ID)) }, kind, row.service("service"), method, PathTemplate.parse(row.getString("path")),
            body, inputs, row.getBoolean("confirm"), row.optBoolean("destructive", false), conditions, row.fields("result"), null,
            row.optPath("urlPath").also { require((kind == ActionKind.OPEN_URL) == (it != null)) },
            row.optString("confirmView").takeIf { it.isNotEmpty() },
            if (row.has("answers")) row.answers("answers") { it.toInt().also { status -> require(status in 400..599) } } else emptyMap())
    }

    private companion object {
        val ID = Regex("[A-Za-z][A-Za-z0-9]{0,63}")
        val CODE = Regex("[A-Z][A-Z0-9]*(_[A-Z0-9]+)+")
        val PARAM = Regex("[A-Za-z][A-Za-z0-9_]{0,63}")
        val SERVICES = setOf("patient", "doctor", "booking", "communication", "staff", "admin")
        fun JSONArray.strings(): List<String> = (0 until length()).map { index -> (get(index) as? String) ?: throw IllegalArgumentException() }
        fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }
        fun JSONObject.id(key: String) = getString(key).also { require(it.matches(ID)) }
        fun JSONObject.positive(key: String) = (get(key) as? Int)?.also { require(it > 0) } ?: throw IllegalArgumentException()
        fun JSONObject.service(key: String) = getString(key).also { require(it in SERVICES) }
        fun JSONObject.path(key: String) = getString(key).also {
            require(it.matches(Regex("/[A-Za-z0-9/_-]+")) && !it.contains("//") && !it.endsWith('/'))
        }
        fun JSONObject.optPath(key: String) = if (has(key)) FieldPath.parse(getString(key)) else null
        fun JSONObject.bindings(): Map<String, Binding> = keys().asSequence().associateWith { key ->
            require(key.matches(PARAM)); Binding.parse(getString(key))
        }
        fun <K> JSONObject.answers(name: String, key: (String) -> K): Map<K, String> = getJSONObject(name).let { rows ->
            rows.keys().asSequence().associate { key(it) to rows.id(it) }
        }
        fun JSONObject.fields(key: String): List<FieldSpec> = optJSONArray(key)?.objects()?.map { field ->
            FieldSpec(FieldPath.parse(field.getString("path")), field.id("label"), FieldFormat.valueOf(field.getString("format").uppercase()))
        } ?: emptyList()
        fun JSONObject.inputs(): List<InputSpec> = optJSONArray("inputs")?.objects()?.map { input ->
            val kind = InputKind.valueOf(input.getString("kind").uppercase())
            val choices = input.optJSONArray("choices")?.strings() ?: emptyList()
            require((kind == InputKind.CHOICE) == choices.isNotEmpty())
            val min = input.optInt("minLength", 0); val max = input.optInt("maxLength", 64)
            require(min in 0..max && max in 1..4000)
            val pattern = if (input.has("pattern")) Regex(input.getString("pattern")) else null
            // An initial value must itself be valid: one of the choices, or text that a declared pattern accepts.
            val initial = if (input.has("initial")) input.getString("initial").also {
                require(if (choices.isNotEmpty()) it in choices else pattern?.matches(it) == true)
            } else null
            InputSpec(input.id("name"), kind, input.getBoolean("required"), min, max, pattern, choices, initial)
        }?.also { list -> require(list.map { it.name }.toSet().size == list.size) } ?: emptyList()
    }
}
