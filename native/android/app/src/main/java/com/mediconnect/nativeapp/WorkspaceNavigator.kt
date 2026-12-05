package com.mediconnect.nativeapp

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.ZoneId

data class ViewState(val rows: List<WorkspaceRow> = emptyList(), val cursor: String? = null, val busy: Boolean = false,
                     val loaded: Boolean = false, val error: String? = null, val truncated: Boolean = false,
                     val inputs: Map<String, String> = emptyMap(), val invalid: Set<String> = emptySet())

data class Frame(val views: List<String>, val parent: WorkspaceRow? = null, val title: String? = null)

enum class ActionStep { EDIT, RUNNING, DONE, FAILED }
data class ActionState(val action: ActionSpec, val viewKey: String, val row: WorkspaceRow?, val step: ActionStep,
                       val inputs: Map<String, String>, val invalid: Set<String> = emptySet(),
                       val result: List<Pair<String, String>> = emptyList(), val error: String? = null)

data class NavigatorState(val destination: Destination? = null, val frames: List<Frame> = emptyList(),
                          val views: Map<String, ViewState> = emptyMap(), val action: ActionState? = null,
                          val link: String? = null)

/** Supplies a payment method ID created by the payment provider's SDK, or null when payment is unavailable. */
fun interface PaymentMethodSource { suspend fun create(): String? }

/**
 * Drives the role destinations. All state is in memory and cleared on sign-out, expiry or backgrounding
 * (the owning model calls [close]). Writes are never retried; after success the view is reloaded from the server.
 */
class WorkspaceNavigator(private val catalog: WorkspaceCatalog?, private val gateway: WorkspaceGateway?,
                         private val scope: CoroutineScope, private val zone: () -> ZoneId = { ZoneId.systemDefault() },
                         private val onSessionEnded: () -> Unit = {}) {
    private val mutable = MutableStateFlow(NavigatorState())
    val state = mutable.asStateFlow()
    private var identity: Identity? = null
    private var profileName: String? = null
    private var generation = 0L
    private val jobs = mutableMapOf<String, Job>()
    private var actionJob: Job? = null
    var payments: PaymentMethodSource? = null

    val available get() = catalog != null && gateway != null

    fun destinations(role: Role): List<Destination> = catalog?.destinationsFor(role) ?: emptyList()

    fun close() {
        generation++
        jobs.values.forEach { it.cancel() }; jobs.clear(); actionJob?.cancel(); actionJob = null
        identity = null; profileName = null
        mutable.value = NavigatorState()
    }

    fun open(identity: Identity, profileName: String?, destinationId: String) {
        val catalog = catalog ?: return
        val destination = catalog.destinationsFor(identity.role).firstOrNull { it.id == destinationId } ?: return
        close()
        this.identity = identity; this.profileName = profileName
        mutable.value = NavigatorState(destination, listOf(Frame(destination.views)))
        destination.views.forEach { prepare(0, it) }
    }

    fun back(): Boolean {
        val current = mutable.value
        if (current.action != null) { dismissAction(); return true }
        if (current.frames.size > 1) {
            val depth = current.frames.size - 1
            jobs.keys.filter { it.startsWith("$depth:") }.forEach { jobs.remove(it)?.cancel() }
            mutable.value = current.copy(frames = current.frames.dropLast(1),
                views = current.views.filterKeys { !it.startsWith("$depth:") })
            return true
        }
        if (current.destination != null) { close(); return true }
        return false
    }

    private fun key(depth: Int, viewId: String) = "$depth:$viewId"

    private fun prepare(depth: Int, viewId: String) {
        val view = catalog?.views?.get(viewId) ?: return
        val inputs = WorkspaceInputs.initial(view.inputs)
        update(key(depth, viewId)) { ViewState(inputs = inputs) }
        val ready = view.inputs.all { !it.required || inputs[it.name].orEmpty().isNotEmpty() }
        if (ready && !view.manualOnly) load(key(depth, viewId))
    }

    fun editViewInput(viewKey: String, name: String, value: String) = update(viewKey) { it.copy(inputs = it.inputs + (name to value), invalid = it.invalid - name) }

    fun search(viewKey: String) = load(viewKey)

    fun load(viewKey: String, more: Boolean = false) {
        val catalog = catalog ?: return; val gateway = gateway ?: return
        val identity = identity ?: return
        if (identity.expired()) { endSession(); return }
        val depth = viewKey.substringBefore(':').toIntOrNull() ?: return
        val frame = mutable.value.frames.getOrNull(depth) ?: return
        val view = catalog.views[viewKey.substringAfter(':')] ?: return
        val current = mutable.value.views[viewKey] ?: return
        if (current.busy || (more && current.cursor == null)) return
        val (inputs, invalid) = WorkspaceInputs.parse(view.inputs, current.inputs, zone())
        if (invalid.isNotEmpty()) { update(viewKey) { it.copy(invalid = invalid) }; return }
        val request = try {
            WorkspaceBindings.view(view, BindingContext(identity, profileName, null, frame.parent?.data, inputs), if (more) current.cursor else null)
        } catch (_: IllegalStateException) { update(viewKey) { it.copy(error = "failed") }; return }
        val token = generation
        update(viewKey) { it.copy(busy = true, error = null, invalid = emptySet()) }
        jobs[viewKey]?.cancel()
        jobs[viewKey] = scope.launch {
            try {
                val page = try { WorkspaceRows.decode(gateway.load(identity, request), view, identity.subject, catalog.maxRows) }
                    catch (failure: ApiFailure) { if (failure.status == 404 && view.notFoundIsEmpty) WorkspacePage(emptyList(), null, false) else throw failure }
                if (token != generation || mutable.value.frames.getOrNull(depth) !== frame) return@launch
                update(viewKey) { state ->
                    val rows = if (more) (state.rows + page.rows).distinctBy { it.key }.take(catalog.maxRows) else page.rows
                    state.copy(rows = rows, cursor = page.cursor.takeIf { rows.size < catalog.maxRows }, busy = false, loaded = true,
                        truncated = page.truncated || (more && state.rows.size + page.rows.size > catalog.maxRows))
                }
            } catch (cancelled: CancellationException) { throw cancelled
            } catch (failure: Exception) {
                if (token != generation || mutable.value.frames.getOrNull(depth) !== frame) return@launch
                if (failure is ApiFailure && failure.status == 401) { endSession(); return@launch }
                update(viewKey) { it.copy(busy = false, loaded = !more && it.loaded, error = errorKey(failure)) }
            }
        }
    }

    /** Starts an action from a view (row = null) or a row. Conditions are re-checked here, not only in the UI. */
    fun startAction(viewKey: String, actionId: String, row: WorkspaceRow?) {
        val catalog = catalog ?: return
        val identity = identity ?: return
        val action = catalog.actions[actionId] ?: return
        val view = catalog.views[viewKey.substringAfter(':')] ?: return
        if (actionId !in (if (row == null) view.viewActions else view.rowActions)) return
        if (row != null && action.condition?.matches(row.data) == false) return
        if (mutable.value.action?.step == ActionStep.RUNNING) return
        if (identity.expired()) { endSession(); return }
        when (action.kind) {
            ActionKind.OPEN -> {
                val child = action.view ?: return
                if (row == null) return
                val depth = mutable.value.frames.size
                mutable.value = mutable.value.copy(frames = mutable.value.frames + Frame(listOf(child), row,
                    view.title?.let { WorkspaceRows.text(row.data, it) }))
                prepare(depth, child)
            }
            else -> {
                val state = ActionState(action, viewKey, row, ActionStep.EDIT, WorkspaceInputs.initial(action.inputs))
                mutable.value = mutable.value.copy(action = state)
                if (!action.confirm && action.inputs.isEmpty()) submitAction()
            }
        }
    }

    fun editActionInput(name: String, value: String) {
        val action = mutable.value.action ?: return
        if (action.step != ActionStep.EDIT) return
        mutable.value = mutable.value.copy(action = action.copy(inputs = action.inputs + (name to value), invalid = action.invalid - name))
    }

    fun dismissAction() {
        val action = mutable.value.action ?: return
        if (action.step == ActionStep.RUNNING) return
        mutable.value = mutable.value.copy(action = null)
    }

    fun consumeLink() { mutable.value = mutable.value.copy(link = null) }

    fun submitAction() {
        val gateway = gateway ?: return
        val identity = identity ?: return
        val state = mutable.value.action ?: return
        if (state.step != ActionStep.EDIT) return
        if (identity.expired()) { endSession(); return }
        val depth = state.viewKey.substringBefore(':').toIntOrNull() ?: return
        val frame = mutable.value.frames.getOrNull(depth) ?: return
        val (inputs, invalid) = WorkspaceInputs.parse(state.action.inputs, state.inputs, zone())
        if (invalid.isNotEmpty()) { mutable.value = mutable.value.copy(action = state.copy(invalid = invalid)); return }
        val token = generation
        mutable.value = mutable.value.copy(action = state.copy(step = ActionStep.RUNNING, invalid = emptySet()))
        actionJob = scope.launch {
            try {
                val payment = if (state.action.kind == ActionKind.PAYMENT) payments?.create() ?: throw PaymentUnavailable() else null
                if (token != generation) return@launch
                val context = BindingContext(identity, profileName, state.row?.data, frame.parent?.data, inputs, payment)
                val request = WorkspaceBindings.action(state.action, context)
                val response = gateway.perform(identity, request)
                if (token != generation) return@launch
                if (state.action.kind == ActionKind.OPEN_URL) {
                    val url = state.action.urlPath?.let { WorkspaceRows.text(response, it) }?.let(SafeLinks::https)
                        ?: throw ApiFailure()
                    mutable.value = mutable.value.copy(action = null, link = url)
                    return@launch
                }
                val result = state.action.result.mapNotNull { field ->
                    WorkspaceRows.value(response, field.path)?.let { field.label to it.toString().take(500) }
                }
                mutable.value = mutable.value.copy(action = state.copy(step = ActionStep.DONE, result = result))
                load(state.viewKey)
            } catch (cancelled: CancellationException) { throw cancelled
            } catch (failure: Exception) {
                if (token != generation) return@launch
                if (failure is ApiFailure && failure.status == 401) { endSession(); return@launch }
                mutable.value = mutable.value.copy(action = state.copy(step = ActionStep.FAILED, error = when (failure) {
                    is PaymentUnavailable -> "paymentUnavailable"
                    is ApiFailure -> if (failure.status == 403) "accessDenied" else "actionFailed"
                    else -> "actionFailed"
                }))
            }
        }
    }

    private fun endSession() { close(); onSessionEnded() }

    private fun errorKey(failure: Exception) = if (failure is ApiFailure && failure.status == 403) "accessDenied" else "failed"

    private fun update(viewKey: String, change: (ViewState) -> ViewState) {
        val current = mutable.value
        mutable.value = current.copy(views = current.views + (viewKey to change(current.views[viewKey] ?: ViewState())))
    }

    class PaymentUnavailable : Exception()
}

/** Returns the row actions that apply to this row (their declared condition holds). */
fun WorkspaceCatalog.rowActions(view: ViewSpec, row: JSONObject): List<ActionSpec> =
    view.rowActions.mapNotNull { actions[it] }.filter { it.condition?.matches(row) != false }
