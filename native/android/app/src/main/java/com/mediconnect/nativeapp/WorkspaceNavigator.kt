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
                     val loaded: Boolean = false, val error: String? = null, val truncated: Boolean = false, val incomplete: Boolean = false, val pages: Int = 0,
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
                         private val onSessionEnded: () -> Unit = {},
                         private val formatter: () -> WorkspaceFormatter? = { null }) {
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
        destination.views.forEach { prepareView(0, it) }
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

    private fun prepareView(depth: Int, viewId: String) {
        val view = catalog?.views?.get(viewId) ?: return
        val inputs = WorkspaceInputs.initial(view.inputs)
        update(key(depth, viewId)) { ViewState(inputs = inputs) }
        val ready = view.inputs.all { !it.required || inputs[it.name].orEmpty().isNotEmpty() }
        if (ready && !view.manualOnly) load(key(depth, viewId))
    }

    fun editViewInput(viewKey: String, name: String, value: String) = update(viewKey) { it.copy(inputs = it.inputs + (name to value), invalid = it.invalid - name) }

    fun search(viewKey: String) = load(viewKey)

    private class Prepared(val view: ViewSpec, val request: ResolvedRequest, val depth: Int, val frame: Frame)

    /** Resolves the request for a view, or marks the view invalid/failed and returns null. */
    private fun prepare(viewKey: String, more: Boolean, identity: Identity): Prepared? {
        val depth = viewKey.substringBefore(':').toIntOrNull() ?: return null
        val frame = mutable.value.frames.getOrNull(depth) ?: return null
        val view = catalog?.views?.get(viewKey.substringAfter(':')) ?: return null
        val current = mutable.value.views[viewKey] ?: return null
        val (inputs, invalid) = WorkspaceInputs.parse(view.inputs, current.inputs, zone())
        if (invalid.isNotEmpty()) { update(viewKey) { it.copy(invalid = invalid) }; return null }
        return try {
            Prepared(view, WorkspaceBindings.view(view, BindingContext(identity, profileName, null, frame.parent?.data, inputs),
                if (more) current.cursor else null), depth, frame)
        } catch (_: IllegalStateException) { update(viewKey) { it.copy(error = "failed") }; null }
    }

    /**
     * Loads one page and stores it. A failed load clears the rows and cursor, so no stale row (or its actions)
     * stays on screen next to the error. Returns true only when fresh server data was stored.
     */
    private suspend fun fetch(viewKey: String, prepared: Prepared, more: Boolean, identity: Identity, token: Long): Boolean {
        val catalog = catalog ?: return false; val gateway = gateway ?: return false
        try {
            val offset = if (more) mutable.value.views[viewKey]?.rows?.size ?: 0 else 0
            val page = try { WorkspaceRows.decode(gateway.load(identity, prepared.request), prepared.view, identity.subject, catalog.maxRows, offset) }
                catch (failure: ApiFailure) { if (failure.status == 404 && prepared.view.notFoundIsEmpty) WorkspacePage(emptyList(), null, false) else throw failure }
            if (token != generation || mutable.value.frames.getOrNull(prepared.depth) !== prepared.frame) return false
            update(viewKey) { state ->
                val rows = if (more) (state.rows + page.rows).distinctBy { it.key }.take(catalog.maxRows) else page.rows
                val pages = if (more) state.pages + 1 else 1
                // Paging stops at the declared row and page limits; the list then says it is truncated.
                val limited = page.cursor != null && (rows.size >= catalog.maxRows || pages >= catalog.maxPages)
                state.copy(rows = rows, cursor = page.cursor.takeUnless { limited }, busy = false, loaded = true, error = null, pages = pages,
                    truncated = page.truncated || limited || (more && state.rows.size + page.rows.size > catalog.maxRows),
                    incomplete = page.incomplete || (more && state.incomplete))
            }
            return true
        } catch (cancelled: CancellationException) { throw cancelled
        } catch (failure: Exception) {
            if (token != generation || mutable.value.frames.getOrNull(prepared.depth) !== prepared.frame) return false
            if (failure is ApiFailure && failure.status == 401) { endSession(); return false }
            // The list changed under its cursor: the server asks for the first page again (a read, asked once).
            if (more && failure is ApiFailure && failure.code == ServerCodes.INVALID_CURSOR) {
                prepare(viewKey, false, identity)?.let { return fetch(viewKey, it, false, identity, token) }
            }
            update(viewKey) { it.copy(rows = emptyList(), cursor = null, truncated = false, incomplete = false, pages = 0, busy = false, loaded = false, error = errorKey(failure)) }
            return false
        }
    }

    fun load(viewKey: String, more: Boolean = false) {
        if (catalog == null || gateway == null) return
        val identity = identity ?: return
        if (identity.expired()) { endSession(); return }
        val current = mutable.value.views[viewKey] ?: return
        if (current.busy || (more && current.cursor == null)) return
        val prepared = prepare(viewKey, more, identity) ?: return
        val token = generation
        update(viewKey) { it.copy(busy = true, error = null, invalid = emptySet()) }
        jobs[viewKey]?.cancel()
        jobs[viewKey] = scope.launch { fetch(viewKey, prepared, more, identity, token) }
    }

    /** Reloads a view from the first page, cancelling any load in flight. Used to confirm a write. */
    private suspend fun reload(viewKey: String, identity: Identity, token: Long): Boolean {
        jobs.remove(viewKey)?.cancel()
        update(viewKey) { it.copy(busy = false) }
        val prepared = prepare(viewKey, false, identity) ?: return false
        update(viewKey) { it.copy(busy = true, error = null, invalid = emptySet()) }
        return fetch(viewKey, prepared, false, identity, token)
    }

    /** Reloads an open view and reports whether fresh server data arrived (confirms a write made elsewhere). */
    suspend fun confirmReload(viewKey: String): Boolean {
        val identity = identity ?: return false
        if (identity.expired()) { endSession(); return false }
        return reload(viewKey, identity, generation)
    }

    /** Starts an action from a view (row = null) or a row. Conditions are re-checked here, not only in the UI. */
    fun startAction(viewKey: String, actionId: String, row: WorkspaceRow?) {
        val catalog = catalog ?: return
        val identity = identity ?: return
        val action = catalog.actions[actionId] ?: return
        val view = catalog.views[viewKey.substringAfter(':')] ?: return
        if (actionId !in (if (row == null) view.viewActions else view.rowActions)) return
        if (row != null && !action.appliesTo(row.data)) return
        if (mutable.value.action?.step == ActionStep.RUNNING) return
        if (identity.expired()) { endSession(); return }
        when (action.kind) {
            ActionKind.OPEN -> {
                val child = action.view ?: return
                if (row == null) return
                val depth = mutable.value.frames.size
                mutable.value = mutable.value.copy(frames = mutable.value.frames + Frame(listOf(child), row,
                    view.title?.let { WorkspaceRows.text(row.data, it) }))
                prepareView(depth, child)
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

    /** A bill payment is being sent: leaving now would hide whether money moved. */
    val paymentInFlight get() = charging && mutable.value.action?.step == ActionStep.RUNNING
    private var charging = false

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
        charging = false
        actionJob = scope.launch {
            try {
                val payment = if (state.action.kind == ActionKind.PAYMENT) payments?.create() ?: throw PaymentUnavailable() else null
                if (token != generation) return@launch
                val context = BindingContext(identity, profileName, state.row?.data, frame.parent?.data, inputs, payment)
                val request = WorkspaceBindings.action(state.action, context)
                charging = payment != null
                val response = gateway.perform(identity, request)
                if (token != generation) return@launch
                if (state.action.kind == ActionKind.OPEN_URL) {
                    val url = state.action.urlPath?.let { WorkspaceRows.text(response, it) }?.let(SafeLinks::https)
                        ?: throw ApiFailure()
                    mutable.value = mutable.value.copy(action = null, link = url)
                    return@launch
                }
                // A payment the provider did not finish is not a success, whatever the HTTP status said.
                if (payment != null && response.opt("success") != true) {
                    fail(state, "answer.${catalog?.paymentStates?.get(response.opt("status") as? String) ?: BookingController.PAYMENT_UNKNOWN}")
                    reloadOthers(depth, null)
                    return@launch
                }
                val result = state.action.result.mapNotNull { field ->
                    WorkspaceRows.value(response, field.path)?.let { value ->
                        field.label to (formatter()?.format(value, field.format) ?: value.toString()).take(catalog?.limits?.result ?: 0)
                    }
                }
                // Success is shown only after confirmation: a server reload of the view that lists the changed resource
                // (the action's confirmView when it is open, else its own view), or, for a view that never lists rows,
                // the typed result (at least one declared field; a dispensed pickup can lack the decrypted name).
                val view = catalog?.views?.get(state.viewKey.substringAfter(':'))
                val confirmKey = state.action.confirmView?.let { "$depth:$it" }?.takeIf { it in mutable.value.views } ?: state.viewKey
                val confirmed = if (view == null || view.manualOnly) state.action.result.isNotEmpty() && result.isNotEmpty()
                    else reload(confirmKey, identity, token)
                if (confirmed && confirmKey != state.viewKey) load(state.viewKey)
                if (charging) reloadOthers(depth, confirmKey)
                if (token != generation) return@launch
                mutable.value = mutable.value.copy(action = state.copy(step = if (confirmed) ActionStep.DONE else ActionStep.FAILED,
                    result = result, error = if (confirmed) null else "unconfirmed"))
            } catch (cancelled: CancellationException) { throw cancelled
            } catch (failure: Exception) {
                if (token != generation) return@launch
                if (failure is ApiFailure && failure.status == 401) { endSession(); return@launch }
                val answer = (failure as? ApiFailure)?.let { catalog?.answer(it, state.action) }
                fail(state, when {
                    failure is PaymentUnavailable -> "paymentUnavailable"
                    answer != null -> "answer.$answer"
                    // No definite refusal: the charge may have been made.
                    charging && (failure as? ApiFailure)?.refused != true -> "answer.${BookingController.PAYMENT_UNKNOWN}"
                    failure is ApiFailure && failure.status == 403 -> "accessDenied"
                    else -> "actionFailed"
                })
                // After a conflict or a payment attempt the shown rows are out of date.
                if (charging) reloadOthers(depth, null) else if ((failure as? ApiFailure)?.status == 409) load(state.viewKey)
            }
        }
    }

    /** After a payment attempt the balance is as old as the bill list, so every view of the screen is read again. */
    private fun reloadOthers(depth: Int, confirmed: String?) =
        mutable.value.views.keys.filter { it.startsWith("$depth:") && it != confirmed }.forEach { load(it) }

    private fun fail(state: ActionState, error: String) {
        mutable.value = mutable.value.copy(action = state.copy(step = ActionStep.FAILED, error = error))
    }

    private fun endSession() { close(); onSessionEnded() }

    private fun errorKey(failure: Exception): String {
        val answer = (failure as? ApiFailure)?.let { catalog?.answer(it) }
        return if (answer != null) "answer.$answer" else if (failure is ApiFailure && failure.status == 403) "accessDenied" else "failed"
    }

    private fun update(viewKey: String, change: (ViewState) -> ViewState) {
        val current = mutable.value
        mutable.value = current.copy(views = current.views + (viewKey to change(current.views[viewKey] ?: ViewState())))
    }

    class PaymentUnavailable : Exception()
}

/** Returns the row actions that apply to this row (their declared conditions hold). */
fun WorkspaceCatalog.rowActions(view: ViewSpec, row: JSONObject): List<ActionSpec> =
    view.rowActions.mapNotNull { actions[it] }.filter { it.appliesTo(row) }
