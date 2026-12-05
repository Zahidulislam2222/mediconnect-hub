package com.mediconnect.nativeapp

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale

/** Raw JSON transport for the custom features; every call still goes through `NativeApi`. */
interface FeatureTransport {
    suspend fun call(identity: Identity, service: String, path: String, query: Map<String, String> = emptyMap(),
                     body: JSONObject? = null, method: NativeHttpMethod? = null): NativeResponse
}

class NativeFeatureTransport(private val api: NativeApi) : FeatureTransport {
    override suspend fun call(identity: Identity, service: String, path: String, query: Map<String, String>,
                              body: JSONObject?, method: NativeHttpMethod?) = api.requestResponse(identity, service, path, query, body, method)
}

/** Shared lifecycle: one owner identity, a generation that invalidates late results, and cancellation on close. */
abstract class FeatureController<S>(initial: S, protected val scope: CoroutineScope) {
    private val initialState = initial
    protected val mutable = MutableStateFlow(initial)
    val state = mutable.asStateFlow()
    protected var owner: Identity? = null
    protected var generation = 0L
    protected var job: Job? = null
    open fun close() { generation++; job?.cancel(); job = null; owner = null; mutable.value = initialState }
    protected fun launch(block: suspend (token: Long, identity: Identity) -> Unit, failed: (Exception) -> Unit) {
        val identity = owner ?: return
        if (identity.expired()) { close(); return }
        val token = ++generation
        job?.cancel()
        job = scope.launch {
            try { block(token, identity) }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) { if (token == generation) failed(failure) }
        }
    }
    protected fun current(token: Long) = token == generation
}

// ---------------------------------------------------------------- Erasure

enum class ErasureStep { IDLE, WORKING, REVIEW, ERASED, IN_PROGRESS, CHANGED, RETRY, FAILED }
data class ErasureState(val step: ErasureStep = ErasureStep.IDLE, val requestId: String? = null)

/** DELETE /me. Shows exactly what the server reports; a completed erasure ends the session. */
class ErasureController(private val transport: FeatureTransport?, private val contract: EndpointContract?, scope: CoroutineScope,
                        private val onErased: () -> Unit) : FeatureController<ErasureState>(ErasureState(), scope) {
    fun open(identity: Identity) { close(); if (identity.role == Role.PATIENT) owner = identity }
    fun submit(typed: String, phrase: String) {
        val transport = transport ?: return; val contract = contract ?: return
        if (typed != phrase || mutable.value.step == ErasureStep.WORKING || owner == null) return
        mutable.value = ErasureState(ErasureStep.WORKING)
        launch({ token, identity ->
            val response = transport.call(identity, contract.service, contract.path, method = NativeHttpMethod.DELETE)
            if (!current(token)) return@launch
            val result = decode(response)
            mutable.value = result
            if (result.step == ErasureStep.ERASED) onErased()
        }) { failure ->
            mutable.value = ErasureState(when ((failure as? ApiFailure)?.outcome) {
                NativeFailureOutcome.ERASURE_IN_PROGRESS -> ErasureStep.IN_PROGRESS
                NativeFailureOutcome.ERASURE_REQUEST_CHANGED -> ErasureStep.CHANGED
                NativeFailureOutcome.ERASURE_RETRY_REQUIRED -> ErasureStep.RETRY
                else -> ErasureStep.FAILED
            })
        }
    }
    companion object {
        private val reference = Regex("[A-Za-z0-9-]{1,128}")
        fun decode(response: NativeResponse): ErasureState {
            val body = JSONTokener(response.body).nextValue() as? JSONObject ?: return ErasureState(ErasureStep.FAILED)
            val status = body.opt("status") as? String
            val id = (body.opt("requestId") as? String)?.takeIf { it.matches(reference) }
            return when {
                response.status == 200 && status == "ERASED_WITH_RETENTION" -> ErasureState(ErasureStep.ERASED, id)
                response.status == 202 && status == "REVIEW_REQUIRED" && id != null -> ErasureState(ErasureStep.REVIEW, id)
                else -> ErasureState(ErasureStep.FAILED)
            }
        }
    }
}

// ---------------------------------------------------------------- Messaging

data class Counterpart(val id: String, val name: String)
data class ChatMessage(val mine: Boolean, val text: String, val time: Instant?)
data class MessagingState(val counterparts: List<Counterpart> = emptyList(), val selected: Counterpart? = null,
                          val messages: List<ChatMessage> = emptyList(), val busy: Boolean = false, val sending: Boolean = false,
                          val error: String? = null, val loaded: Boolean = false)

class MessagingController(private val transport: FeatureTransport?, private val contract: MessagingContract?, scope: CoroutineScope)
    : FeatureController<MessagingState>(MessagingState(), scope) {
    private var poll: Job? = null
    override fun close() { poll?.cancel(); poll = null; super.close() }

    fun open(identity: Identity) {
        close()
        if (identity.role != Role.PATIENT && identity.role != Role.DOCTOR) return
        owner = identity; loadCounterparts()
    }

    fun loadCounterparts() {
        val transport = transport ?: return; val contract = contract ?: return
        mutable.value = mutable.value.copy(busy = true, error = null)
        launch({ token, identity ->
            val patient = identity.role == Role.PATIENT
            val response = transport.call(identity, contract.counterpartService, contract.counterpartPath,
                mapOf((if (patient) "patientId" else "doctorId") to identity.subject))
            if (!current(token)) return@launch
            mutable.value = mutable.value.copy(counterparts = counterparts(response.body, identity, contract), busy = false, loaded = true)
        }) { mutable.value = mutable.value.copy(busy = false, error = "failed") }
    }

    fun select(counterpart: Counterpart) {
        if (mutable.value.counterparts.none { it == counterpart }) return
        poll?.cancel()
        mutable.value = mutable.value.copy(selected = counterpart, messages = emptyList(), error = null)
        refresh()
        val interval = (contract ?: return).refreshSeconds * 1000L
        val token = generation
        poll = scope.launch {
            while (isActive) { delay(interval); if (generation == token && !mutable.value.busy && !mutable.value.sending) refresh(quiet = true) }
        }
    }

    fun back() { poll?.cancel(); poll = null; mutable.value = mutable.value.copy(selected = null, messages = emptyList(), error = null) }

    fun refresh(quiet: Boolean = false) {
        val transport = transport ?: return; val contract = contract ?: return
        val selected = mutable.value.selected ?: return
        val identity = owner ?: return
        if (identity.expired()) { close(); return }
        if (!quiet) mutable.value = mutable.value.copy(busy = true, error = null)
        val token = generation
        scope.launch {
            try {
                val response = transport.call(identity, contract.historyService, contract.historyPath, mapOf("recipientId" to selected.id))
                if (token != generation || mutable.value.selected != selected) return@launch
                mutable.value = mutable.value.copy(messages = history(response.body, identity), busy = false)
            } catch (cancelled: CancellationException) { throw cancelled
            } catch (_: Exception) {
                if (token == generation && mutable.value.selected == selected) mutable.value = mutable.value.copy(busy = false, error = "failed")
            }
        }
    }

    fun send(text: String) {
        val transport = transport ?: return; val contract = contract ?: return
        val selected = mutable.value.selected ?: return
        val identity = owner ?: return
        val trimmed = text.trim()
        if (trimmed.isEmpty() || trimmed.length > contract.maxMessageLength || mutable.value.sending) return
        if (identity.expired()) { close(); return }
        mutable.value = mutable.value.copy(sending = true, error = null)
        val token = generation
        scope.launch {
            try {
                transport.call(identity, contract.historyService, contract.sendPath, body = JSONObject()
                    .put("routeKey", contract.sendRouteKey).put("body", JSONObject().put("recipientId", selected.id).put("text", trimmed)))
                if (token != generation) return@launch
                mutable.value = mutable.value.copy(sending = false)
                refresh(quiet = true)
            } catch (cancelled: CancellationException) { throw cancelled
            } catch (_: Exception) { if (token == generation) mutable.value = mutable.value.copy(sending = false, error = "sendFailed") }
        }
    }

    companion object {
        fun counterparts(body: String, identity: Identity, contract: MessagingContract): List<Counterpart> {
            val source = JSONTokener(body).nextValue()
            val rows = when (source) {
                is JSONArray -> source
                is JSONObject -> contract.counterpartListKeys.firstNotNullOfOrNull { source.optJSONArray(it) } ?: throw ApiFailure()
                else -> throw ApiFailure()
            }
            val patient = identity.role == Role.PATIENT
            val ownKey = if (patient) "patientId" else "doctorId"
            val otherKey = if (patient) "doctorId" else "patientId"
            val nameKey = if (patient) "doctorName" else "patientName"
            return (0 until rows.length()).map { rows.getJSONObject(it) }.mapNotNull { row ->
                if (row.optString(ownKey) != identity.subject) throw ApiFailure(403)
                val id = (row.opt(otherKey) as? String)?.takeIf { it.matches(Regex("[A-Za-z0-9._-]{1,128}")) } ?: return@mapNotNull null
                Counterpart(id, (row.opt(nameKey) as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(200) ?: id)
            }.distinctBy { it.id }
        }

        fun history(body: String, identity: Identity): List<ChatMessage> {
            val source = JSONTokener(body).nextValue()
            val rows = source as? JSONArray ?: (source as? JSONObject)?.optJSONArray("messages") ?: throw ApiFailure()
            return (0 until rows.length()).mapNotNull { index ->
                val row = rows.optJSONObject(index) ?: return@mapNotNull null
                val text = (row.opt("text") as? String)?.take(4000) ?: return@mapNotNull null
                ChatMessage(row.optString("senderId") == identity.subject, text, row.opt("timestamp")?.let { WorkspaceFormatter.instant(it) })
            }.sortedBy { it.time ?: Instant.EPOCH }.takeLast(500)
        }
    }
}

// ---------------------------------------------------------------- Assistant (Rule 24)

data class AssistantTurn(val mine: Boolean, val text: String)
data class AssistantState(val open: Boolean = false, val turns: List<AssistantTurn> = emptyList(), val sessionId: String? = null,
                          val remaining: Int? = null, val busy: Boolean = false, val error: String? = null)

class AssistantController(private val transport: FeatureTransport?, private val contract: EndpointContract?, scope: CoroutineScope)
    : FeatureController<AssistantState>(AssistantState(), scope) {
    val available get() = transport != null && contract != null
    fun open(identity: Identity) { close(); owner = identity; mutable.value = AssistantState(open = true) }

    fun start() = exchange(null)
    fun send(text: String) {
        val trimmed = text.trim()
        val contract = contract ?: return
        if (trimmed.isEmpty() || trimmed.length > contract.maxLength || mutable.value.sessionId == null) return
        mutable.value = mutable.value.copy(turns = (mutable.value.turns + AssistantTurn(true, trimmed)).takeLast(100))
        exchange(trimmed)
    }

    private fun exchange(message: String?) {
        val transport = transport ?: return; val contract = contract ?: return
        if (mutable.value.busy || !mutable.value.open) return
        val session = mutable.value.sessionId
        mutable.value = mutable.value.copy(busy = true, error = null)
        launch({ token, identity ->
            val body = JSONObject().put("message", message ?: JSONObject.NULL)
            session?.let { body.put("sessionId", it) }
            val reply = JSONTokener(transport.call(identity, contract.service, contract.path, body = body).body).nextValue() as? JSONObject
                ?: throw ApiFailure()
            if (!current(token)) return@launch
            val sessionId = (reply.opt("sessionId") as? String)?.takeIf { it.matches(Regex("[A-Za-z0-9_-]{1,128}")) } ?: throw ApiFailure()
            if (session != null && sessionId != session) throw ApiFailure()
            val text = (reply.opt("message") as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(4000) ?: throw ApiFailure()
            mutable.value = mutable.value.copy(sessionId = sessionId, busy = false,
                remaining = (reply.opt("remaining") as? Int)?.takeIf { it >= 0 },
                turns = (mutable.value.turns + AssistantTurn(false, text)).takeLast(100))
        }) { failure ->
            mutable.value = mutable.value.copy(busy = false, error = if ((failure as? ApiFailure)?.status == 429) "limit" else "failed")
        }
    }
}

// ---------------------------------------------------------------- Symptom checker

data class SymptomResult(val risk: String, val reason: String)
data class SymptomState(val busy: Boolean = false, val result: SymptomResult? = null, val error: String? = null)

class SymptomController(private val transport: FeatureTransport?, private val contract: EndpointContract?, private val risks: Set<String>,
                        scope: CoroutineScope) : FeatureController<SymptomState>(SymptomState(), scope) {
    fun open(identity: Identity) { close(); if (identity.role == Role.PATIENT) owner = identity }
    fun check(text: String) {
        val transport = transport ?: return; val contract = contract ?: return
        val trimmed = text.trim()
        if (trimmed.isEmpty() || trimmed.length > contract.maxLength || mutable.value.busy) return
        mutable.value = SymptomState(busy = true)
        launch({ token, identity ->
            val response = transport.call(identity, contract.service, contract.path, body = JSONObject().put("text", trimmed))
            if (!current(token)) return@launch
            mutable.value = decode(response.body, risks)?.let { SymptomState(result = it) } ?: SymptomState(error = "unexpected")
        }) { mutable.value = SymptomState(error = "failed") }
    }
    companion object {
        fun decode(body: String, risks: Set<String>): SymptomResult? = runCatching {
            val row = JSONTokener(body).nextValue() as JSONObject
            require(row.opt("success") == true && row.opt("status") == "available")
            val analysis = row.getJSONObject("analysis")
            val risk = analysis.get("risk") as String; val reason = (analysis.get("reason") as String).trim()
            require(risk in risks && reason.isNotEmpty())
            SymptomResult(risk, reason.take(4000))
        }.getOrNull()
    }
}

// ---------------------------------------------------------------- Booking

data class Doctor(val id: String, val name: String, val specialization: String?, val fee: String?)
enum class BookingStep { CLOSED, DOCTORS, SLOTS, CONFIRM, WORKING, BOOKED, FAILED, TAKEN, PAYMENT_UNAVAILABLE }
data class BookingState(val step: BookingStep = BookingStep.CLOSED, val doctors: List<Doctor> = emptyList(),
                        val doctor: Doctor? = null, val slots: List<Instant> = emptyList(), val slot: Instant? = null,
                        val busy: Boolean = false, val error: String? = null)

class BookingController(private val transport: FeatureTransport?, private val contract: BookingContract?, scope: CoroutineScope,
                        private val payments: () -> PaymentMethodSource?, private val booked: () -> Unit,
                        private val clock: () -> Instant = { Instant.now() }) : FeatureController<BookingState>(BookingState(), scope) {
    fun open(identity: Identity) {
        val transport = transport ?: return; val contract = contract ?: return
        close(); if (identity.role != Role.PATIENT) return
        owner = identity
        mutable.value = BookingState(BookingStep.DOCTORS, busy = true)
        launch({ token, caller ->
            val response = transport.call(caller, contract.doctorsService, contract.doctorsPath)
            if (!current(token)) return@launch
            mutable.value = mutable.value.copy(doctors = doctors(response.body, contract), busy = false)
        }) { mutable.value = mutable.value.copy(busy = false, error = "failed") }
    }

    fun choose(doctor: Doctor) {
        val transport = transport ?: return; val contract = contract ?: return
        if (mutable.value.doctors.none { it == doctor }) return
        mutable.value = mutable.value.copy(step = BookingStep.SLOTS, doctor = doctor, slots = emptyList(), busy = true, error = null)
        launch({ token, identity ->
            val schedulePath = WorkspaceBindings.path(contract.schedulePath,
                BindingContext(identity, null, JSONObject().put("doctorId", doctor.id), null, emptyMap()))
            val schedule = JSONTokener(transport.call(identity, contract.doctorsService, schedulePath).body).nextValue() as? JSONObject
                ?: throw ApiFailure()
            val taken = mutableSetOf<Instant>()
            var cursor: String? = null
            val seen = mutableSetOf<String>()
            for (page in 0 until contract.maxAvailabilityPages) {
                val query = mutableMapOf("doctorId" to doctor.id); cursor?.let { query["startKey"] = it }
                val body = JSONTokener(transport.call(identity, contract.availabilityService, contract.availabilityPath, query).body).nextValue()
                taken += takenSlots(body, contract)
                cursor = (body as? JSONObject)?.optJSONObject("lastEvaluatedKey")?.takeIf { it.length() > 0 }?.toString() ?: break
                if (!seen.add(cursor)) throw ApiFailure()
                if (page == contract.maxAvailabilityPages - 1) throw ApiFailure()
            }
            if (!current(token)) return@launch
            mutable.value = mutable.value.copy(slots = slots(schedule, taken, contract, clock()), busy = false)
        }) { mutable.value = mutable.value.copy(busy = false, error = "failed") }
    }

    fun pick(slot: Instant) {
        if (mutable.value.step != BookingStep.SLOTS || slot !in mutable.value.slots) return
        mutable.value = mutable.value.copy(step = BookingStep.CONFIRM, slot = slot)
    }

    fun back() {
        when (mutable.value.step) {
            BookingStep.CONFIRM -> mutable.value = mutable.value.copy(step = BookingStep.SLOTS, slot = null)
            BookingStep.SLOTS, BookingStep.TAKEN -> mutable.value = mutable.value.copy(step = BookingStep.DOCTORS, doctor = null, slots = emptyList(), error = null)
            else -> close()
        }
    }

    fun confirm() {
        val transport = transport ?: return; val contract = contract ?: return
        val state = mutable.value
        val doctor = state.doctor ?: return; val slot = state.slot ?: return
        if (state.step != BookingStep.CONFIRM) return
        val source = payments()
        if (source == null) { mutable.value = state.copy(step = BookingStep.PAYMENT_UNAVAILABLE); return }
        mutable.value = state.copy(step = BookingStep.WORKING)
        launch({ token, identity ->
            val paymentToken = source.create() ?: throw NoPayment()
            if (!current(token)) return@launch
            transport.call(identity, contract.availabilityService, contract.bookPath, body = JSONObject()
                .put("doctorId", doctor.id).put("doctorName", doctor.name).put("timeSlot", slot.toString()).put("paymentToken", paymentToken))
            if (!current(token)) return@launch
            mutable.value = mutable.value.copy(step = BookingStep.BOOKED)
            booked()
        }) { failure ->
            mutable.value = mutable.value.copy(step = when {
                failure is NoPayment -> BookingStep.CONFIRM
                failure is ApiFailure && failure.status == 409 -> BookingStep.TAKEN
                else -> BookingStep.FAILED
            })
        }
    }

    private class NoPayment : Exception()

    companion object {
        private val idPattern = Regex("[A-Za-z0-9._-]{1,128}")
        private val window = Regex("([01][0-9]|2[0-3]):([0-5][0-9])-([01][0-9]|2[0-4]):([0-5][0-9])")

        fun doctors(body: String, contract: BookingContract): List<Doctor> {
            val source = JSONTokener(body).nextValue()
            val rows = source as? JSONArray ?: (source as? JSONObject)?.let { root -> contract.doctorListKeys.firstNotNullOfOrNull { root.optJSONArray(it) } }
                ?: throw ApiFailure()
            return (0 until rows.length()).mapNotNull { rows.optJSONObject(it) }.mapNotNull { row ->
                val id = (row.opt("doctorId") as? String)?.takeIf { it.matches(idPattern) } ?: return@mapNotNull null
                val name = (row.opt("name") as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(200) ?: return@mapNotNull null
                Doctor(id, name, (row.opt("specialization") as? String)?.take(200), row.opt("consultationFee")?.toString()?.take(20))
            }.distinctBy { it.id }
        }

        fun takenSlots(body: Any?, contract: BookingContract): Set<Instant> {
            val rows = body as? JSONArray ?: (body as? JSONObject)?.let { root -> contract.availabilityListKeys.firstNotNullOfOrNull { root.optJSONArray(it) } }
                ?: throw ApiFailure()
            return (0 until rows.length()).mapNotNull { rows.optJSONObject(it) }.mapNotNull { row ->
                val status = (row.opt("status") as? String) ?: row.optJSONObject("resource")?.opt("status") as? String
                if (status != null && status.uppercase() in contract.inactiveStatuses) return@mapNotNull null
                val time = (row.opt("timeSlot") as? String) ?: row.optJSONObject("resource")?.opt("start") as? String
                time?.let { WorkspaceFormatter.instant(it) }
            }.toSet()
        }

        /** Free slots in the doctor's own time zone, from now until the horizon, minus active bookings. */
        fun slots(schedule: JSONObject, taken: Set<Instant>, contract: BookingContract, now: Instant): List<Instant> {
            val zone = (schedule.opt("timezone") as? String)?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: throw ApiFailure()
            val days = schedule.optJSONObject("schedule") ?: throw ApiFailure()
            val today = now.atZone(zone).toLocalDate()
            val step = Duration.ofMinutes(contract.slotMinutes.toLong())
            val result = mutableListOf<Instant>()
            for (offset in 0 until contract.horizonDays) {
                val date: LocalDate = today.plusDays(offset.toLong())
                val name = date.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.ENGLISH)
                val value = (days.opt(name) as? String)?.trim() ?: continue
                val match = window.matchEntire(value) ?: continue
                val start = LocalTime.of(match.groupValues[1].toInt(), match.groupValues[2].toInt())
                val endHour = match.groupValues[3].toInt()
                val end = if (endHour == 24) LocalTime.MAX else LocalTime.of(endHour, match.groupValues[4].toInt())
                var slot = date.atTime(start).atZone(zone)
                val close = date.atTime(end).atZone(zone)
                while (!slot.plus(step).isAfter(close)) {
                    val instant = slot.toInstant()
                    if (instant.isAfter(now) && instant !in taken) result += instant
                    slot = slot.plus(step)
                }
            }
            return result
        }
    }
}
