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
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale
import java.util.UUID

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
    /** True once DELETE /me may have reached the server and no outcome has arrived. */
    val inFlight get() = mutable.value.step == ErasureStep.WORKING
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
                          val error: String? = null, val loaded: Boolean = false,
                          /** Text of a send that did not succeed, given back to the input so it is not lost. */
                          val unsent: String? = null,
                          /** Grows with every such send, so the input is refilled even when the same text fails twice. */
                          val failedSends: Int = 0)

class MessagingController(private val transport: FeatureTransport?, private val contract: MessagingContract?, scope: CoroutineScope,
                          private val newId: () -> String = { UUID.randomUUID().toString() })
    : FeatureController<MessagingState>(MessagingState(), scope) {
    /** [shown]: how many own messages with this text the conversation already showed when it was sent. */
    private data class Unconfirmed(val recipient: String, val text: String, val messageId: String, val shown: Int)
    /** The last message without a success answer: sending the same text again repeats its id, so the server stores it once. */
    private var unconfirmed: Unconfirmed? = null
    private fun shown(text: String) = mutable.value.messages.count { it.mine && it.text == text }
    /** The conversation now shows the message, so it was stored: the same text sent later is a new message. */
    private fun forgetStored(recipient: String) {
        unconfirmed?.let { if (it.recipient == recipient && shown(it.text) > it.shown) unconfirmed = null }
    }
    private var poll: Job? = null
    private var history: Job? = null
    private var sending: Job? = null
    /** Identifies the open conversation; reloading the conversation list does not stop its polling. */
    private var selection = 0L
    /** Stops the open conversation; returns true when a send was cancelled before its outcome was known. */
    private fun stopConversation(): Boolean {
        val interrupted = sending?.isActive == true
        selection++; poll?.cancel(); poll = null; history?.cancel(); history = null; sending?.cancel(); sending = null
        return interrupted
    }
    override fun close() { stopConversation(); unconfirmed = null; super.close() }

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
        val interrupted = stopConversation()
        mutable.value = mutable.value.copy(selected = counterpart, messages = emptyList(), error = if (interrupted) "sendInterrupted" else null, sending = false, unsent = null)
        refresh()
        val interval = (contract ?: return).refreshSeconds * 1000L
        val mine = selection
        poll = scope.launch {
            while (isActive) { delay(interval); if (selection == mine && owner != null && !mutable.value.busy && !mutable.value.sending) refresh(quiet = true) }
        }
    }

    fun back() {
        val interrupted = stopConversation()
        mutable.value = mutable.value.copy(selected = null, messages = emptyList(), sending = false, error = if (interrupted) "sendInterrupted" else null, unsent = null)
    }

    fun refresh(quiet: Boolean = false) {
        val transport = transport ?: return; val contract = contract ?: return
        val selected = mutable.value.selected ?: return
        val identity = owner ?: return
        if (identity.expired()) { close(); return }
        if (!quiet) mutable.value = mutable.value.copy(busy = true, error = null)
        val token = generation
        // Newest request wins: a slower, older history response can never replace a newer one.
        history?.cancel()
        history = scope.launch {
            try {
                val response = transport.call(identity, contract.historyService, contract.historyPath, mapOf("recipientId" to selected.id))
                if (token != generation || mutable.value.selected != selected) return@launch
                mutable.value = mutable.value.copy(messages = history(response.body, identity, contract), busy = false, error = null)
                forgetStored(selected.id)
            } catch (cancelled: CancellationException) { throw cancelled
            } catch (_: Exception) {
                // A requested refresh that fails clears the thread (no stale data next to the error); a failed background
                // poll keeps what was last confirmed and shows the error.
                if (token == generation && mutable.value.selected == selected)
                    mutable.value = mutable.value.copy(messages = if (quiet) mutable.value.messages else emptyList(), busy = false, error = "failed")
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
        mutable.value = mutable.value.copy(sending = true, error = null, unsent = null)
        val token = generation
        val message = unconfirmed?.takeIf { it.recipient == selected.id && it.text == trimmed } ?: Unconfirmed(selected.id, trimmed, newId(), shown(trimmed))
        unconfirmed = message
        sending = scope.launch {
            try {
                transport.call(identity, contract.historyService, contract.sendPath, body = JSONObject()
                    .put("type", contract.sendType).put("recipientId", selected.id).put("content", trimmed).put("messageId", message.messageId))
                if (token != generation) return@launch
                unconfirmed = null
                mutable.value = mutable.value.copy(sending = false)
                refresh(quiet = true)
            } catch (cancelled: CancellationException) { throw cancelled
            } catch (failure: Exception) {
                if (token == generation) mutable.value = mutable.value.copy(sending = false, error = sendError(failure),
                    unsent = trimmed, failedSends = mutable.value.failedSends + 1)
            }
        }
    }

    companion object {
        /** Only a 4xx proves that the message was refused; anything else may have been stored. */
        private fun sendError(failure: Exception): String = when {
            failure is ApiFailure && failure.code == ServerCodes.ACCOUNT_SUSPENDED -> "suspended"
            failure is ApiFailure && failure.refused -> "sendFailed"
            else -> "sendUnconfirmed"
        }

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
                Counterpart(id, (row.opt(nameKey) as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(contract.limits.name) ?: id)
            }.distinctBy { it.id }
        }

        fun history(body: String, identity: Identity, contract: MessagingContract): List<ChatMessage> {
            val source = JSONTokener(body).nextValue()
            val rows = source as? JSONArray ?: (source as? JSONObject)?.optJSONArray("messages") ?: throw ApiFailure()
            return (0 until rows.length()).mapNotNull { index ->
                val row = rows.optJSONObject(index) ?: return@mapNotNull null
                val text = (row.opt("text") as? String)?.take(contract.limits.text) ?: return@mapNotNull null
                ChatMessage(row.optString("senderId") == identity.subject, text, row.opt("timestamp")?.let { WorkspaceFormatter.instant(it) })
            }.sortedBy { it.time ?: Instant.EPOCH }.takeLast(contract.limits.history)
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
        mutable.value = mutable.value.copy(turns = (mutable.value.turns + AssistantTurn(true, trimmed)).takeLast(contract.limits.turns))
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
            val text = (reply.opt("message") as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(contract.limits.text) ?: throw ApiFailure()
            mutable.value = mutable.value.copy(sessionId = sessionId, busy = false,
                remaining = (reply.opt("remaining") as? Int)?.takeIf { it >= 0 },
                turns = (mutable.value.turns + AssistantTurn(false, text)).takeLast(contract.limits.turns))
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
            mutable.value = decode(response.body, risks, contract.limits.text)?.let { SymptomState(result = it) } ?: SymptomState(error = "unexpected")
        }) { mutable.value = SymptomState(error = "failed") }
    }
    companion object {
        fun decode(body: String, risks: Set<String>, maxText: Int): SymptomResult? = runCatching {
            val row = JSONTokener(body).nextValue() as JSONObject
            require(row.opt("success") == true && row.opt("status") == "available")
            val analysis = row.getJSONObject("analysis")
            val risk = analysis.get("risk") as String; val reason = (analysis.get("reason") as String).trim()
            require(risk in risks && reason.isNotEmpty())
            SymptomResult(risk, reason.take(maxText))
        }.getOrNull()
    }
}

// ---------------------------------------------------------------- Booking

data class Doctor(val id: String, val name: String, val specialization: String?, val fee: String?)
enum class BookingStep { CLOSED, DOCTORS, SLOTS, CONFIRM, WORKING, BOOKED, UNCONFIRMED, FAILED, PAYMENT_UNAVAILABLE }
data class BookingState(val step: BookingStep = BookingStep.CLOSED, val doctors: List<Doctor> = emptyList(),
                        val doctor: Doctor? = null, val slots: List<Instant> = emptyList(), val slot: Instant? = null, val zone: ZoneId? = null,
                        val busy: Boolean = false, val error: String? = null,
                        /** The chosen time was refused; the free times below were read again. */
                        val taken: Boolean = false,
                        /** Copy key (contract `answers`) that says why the booking failed and whether money may have moved. */
                        val answer: String? = null)

class BookingController(private val transport: FeatureTransport?, private val contract: BookingContract?, scope: CoroutineScope,
                        private val payments: () -> PaymentMethodSource?, private val booked: suspend () -> Boolean,
                        private val clock: () -> Instant = { Instant.now() },
                        private val answers: (ApiFailure) -> String? = { null }) : FeatureController<BookingState>(BookingState(), scope) {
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

    fun choose(doctor: Doctor) = readSlots(doctor, taken = false)

    private fun readSlots(doctor: Doctor, taken: Boolean) {
        val transport = transport ?: return; val contract = contract ?: return
        if (mutable.value.doctors.none { it == doctor }) return
        mutable.value = mutable.value.copy(step = BookingStep.SLOTS, doctor = doctor, slots = emptyList(), slot = null, zone = null, busy = true,
            error = null, taken = taken)
        launch({ token, identity ->
            val schedulePath = WorkspaceBindings.path(contract.schedulePath,
                BindingContext(identity, null, JSONObject().put("doctorId", doctor.id), null, emptyMap()))
            val schedule = JSONTokener(transport.call(identity, contract.doctorsService, schedulePath).body).nextValue() as? JSONObject
                ?: throw ApiFailure()
            val occupied = mutableListOf<Instant>()
            var cursor: String? = null
            val seen = mutableSetOf<String>()
            for (page in 0 until contract.maxAvailabilityPages) {
                val query = mutableMapOf("doctorId" to doctor.id); cursor?.let { query["startKey"] = it }
                val body = JSONTokener(transport.call(identity, contract.availabilityService, contract.availabilityPath, query).body).nextValue()
                occupied += takenSlots(body, contract)
                cursor = (body as? JSONObject)?.optJSONObject("lastEvaluatedKey")?.takeIf { it.length() > 0 }?.toString() ?: break
                if (!seen.add(cursor)) throw ApiFailure()
                if (page == contract.maxAvailabilityPages - 1) throw ApiFailure()
            }
            if (!current(token)) return@launch
            mutable.value = mutable.value.copy(slots = slots(schedule, occupied, contract, clock()), zone = zone(schedule), busy = false)
        }) { mutable.value = mutable.value.copy(busy = false, error = "failed") }
    }

    fun pick(slot: Instant) {
        if (mutable.value.step != BookingStep.SLOTS || slot !in mutable.value.slots) return
        mutable.value = mutable.value.copy(step = BookingStep.CONFIRM, slot = slot, taken = false)
    }

    fun back() {
        when (mutable.value.step) {
            BookingStep.CONFIRM -> mutable.value = mutable.value.copy(step = BookingStep.SLOTS, slot = null)
            BookingStep.SLOTS -> mutable.value = mutable.value.copy(step = BookingStep.DOCTORS, doctor = null, slots = emptyList(), zone = null, error = null, taken = false)
            else -> close()
        }
    }

    /** A booking payment is being sent: leaving now would hide whether money moved. */
    val paymentInFlight get() = sent && mutable.value.step == BookingStep.WORKING
    private var sent = false

    fun confirm() {
        val transport = transport ?: return; val contract = contract ?: return
        val state = mutable.value
        val doctor = state.doctor ?: return; val slot = state.slot ?: return
        if (state.step != BookingStep.CONFIRM) return
        val source = payments()
        if (source == null) { mutable.value = state.copy(step = BookingStep.PAYMENT_UNAVAILABLE); return }
        mutable.value = state.copy(step = BookingStep.WORKING)
        sent = false
        launch({ token, identity ->
            val paymentToken = source.create() ?: throw NoPayment()
            if (!current(token)) return@launch
            sent = true
            transport.call(identity, contract.availabilityService, contract.bookPath, body = JSONObject()
                .put("doctorId", doctor.id).put("doctorName", doctor.name).put("timeSlot", slot.toString()).put("paymentToken", paymentToken))
            if (!current(token)) return@launch
            // Booked is shown only after the appointment list was reloaded from the server.
            val confirmed = booked()
            if (!current(token)) return@launch
            mutable.value = mutable.value.copy(step = if (confirmed) BookingStep.BOOKED else BookingStep.UNCONFIRMED)
        }) { failure ->
            when {
                failure is NoPayment -> mutable.value = mutable.value.copy(step = BookingStep.CONFIRM)
                // Nothing was charged: only the free times are read again, the booking is never sent again.
                failure is ApiFailure && failure.status == 409 -> readSlots(doctor, taken = true)
                else -> mutable.value = mutable.value.copy(step = BookingStep.FAILED, answer = bookingAnswer(failure, sent))
            }
        }
    }

    /** A coded answer says what happened to the money; without a definite one the visit may have been paid. */
    private fun bookingAnswer(failure: Exception, sent: Boolean): String? {
        val api = failure as? ApiFailure
        return api?.let(answers) ?: PAYMENT_UNKNOWN.takeIf { sent && api?.refused != true }
    }

    private class NoPayment : Exception()

    companion object {
        const val PAYMENT_UNKNOWN = "paymentUnknown"
        private val idPattern = Regex("[A-Za-z0-9._-]{1,128}")

        fun doctors(body: String, contract: BookingContract): List<Doctor> {
            val source = JSONTokener(body).nextValue()
            val rows = source as? JSONArray ?: (source as? JSONObject)?.let { root -> contract.doctorListKeys.firstNotNullOfOrNull { root.optJSONArray(it) } }
                ?: throw ApiFailure()
            return (0 until rows.length()).mapNotNull { rows.optJSONObject(it) }.mapNotNull { row ->
                val id = (row.opt("doctorId") as? String)?.takeIf { it.matches(idPattern) } ?: return@mapNotNull null
                val name = (row.opt("name") as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(contract.limits.name) ?: return@mapNotNull null
                Doctor(id, name, (row.opt("specialization") as? String)?.take(contract.limits.name), row.opt("consultationFee")?.toString()?.take(contract.limits.fee))
            }.distinctBy { it.id }
        }

        /**
         * Start instants of active bookings, as the web's `occupiedStarts`: every row needs a status, cancelled rows
         * are ignored, and an active row without a valid offset timestamp fails the whole availability (no guessing).
         */
        fun takenSlots(body: Any?, contract: BookingContract): List<Instant> {
            val rows = body as? JSONArray ?: (body as? JSONObject)?.let { root -> contract.availabilityListKeys.firstNotNullOfOrNull { root.optJSONArray(it) } }
                ?: throw ApiFailure()
            return (0 until rows.length()).map { rows.opt(it) as? JSONObject ?: throw ApiFailure() }.mapNotNull { row ->
                val status = (row.opt("status") as? String)?.takeIf { it.isNotEmpty() } ?: throw ApiFailure()
                if (status.uppercase() in contract.inactiveStatuses) return@mapNotNull null
                val raw = (row.optJSONObject("resource")?.opt("start") as? String)?.takeIf { it.isNotEmpty() } ?: row.opt("timeSlot") as? String
                try { OffsetDateTime.parse(raw ?: throw ApiFailure()).toInstant() } catch (_: java.time.format.DateTimeParseException) { throw ApiFailure() }
            }
        }

        private val clock = Regex("([01][0-9]|2[0-3]):([0-5][0-9])")
        private fun minutes(value: String): Int = clock.matchEntire(value)?.let { it.groupValues[1].toInt() * 60 + it.groupValues[2].toInt() }
            ?: throw ApiFailure()

        /**
         * Free slots for one date, ported from the web's `bookingSlots` (src/lib/booking-availability.ts): wall-clock
         * slots in the doctor's zone aligned to the shift start; times skipped or repeated by a clock change are not
         * offered; a slot must end inside the shift on the same date, start after now and not overlap any booking.
         */
        fun daySlots(date: LocalDate, zone: ZoneId, shift: String, taken: List<Instant>, slotMinutes: Int, now: Instant): List<Instant> {
            if (shift == "OFF") return emptyList()
            val range = shift.split("-")
            if (range.size != 2) throw ApiFailure()
            val start = minutes(range[0]); val end = minutes(range[1])
            if (end <= start || slotMinutes <= 0) throw ApiFailure()
            val duration = Duration.ofMinutes(slotMinutes.toLong())
            val result = mutableListOf<Instant>()
            var wall = start
            while (wall + slotMinutes <= end) {
                val local = date.atTime(wall / 60, wall % 60)
                val offsets = zone.rules.getValidOffsets(local)
                if (offsets.size == 1) {
                    val instant = local.atOffset(offsets.single()).toInstant()
                    val finish = instant.plus(duration).atZone(zone)
                    val finishMinutes = finish.hour * 60 + finish.minute
                    val overlaps = taken.any { instant < it.plus(duration) && instant.plus(duration) > it }
                    if (instant.isAfter(now) && finish.toLocalDate() == date && finishMinutes <= end && !overlaps) result += instant
                }
                wall += slotMinutes
            }
            return result.sorted()
        }

        fun zone(schedule: JSONObject): ZoneId =
            (schedule.opt("timezone") as? String)?.takeIf { it.isNotEmpty() }?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: throw ApiFailure()

        /**
         * Free slots from today until the horizon in the doctor's zone. The web asks for one date and fails that date when
         * its weekday has no schedule entry; here such a date offers no slots and the other dates are unaffected.
         */
        fun slots(schedule: JSONObject, taken: List<Instant>, contract: BookingContract, now: Instant): List<Instant> {
            val zone = zone(schedule)
            val days = schedule.optJSONObject("schedule") ?: throw ApiFailure()
            val today = now.atZone(zone).toLocalDate()
            return (0 until contract.horizonDays).flatMap { offset ->
                val date: LocalDate = today.plusDays(offset.toLong())
                val shift = days.opt(date.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.ENGLISH)) ?: return@flatMap emptyList()
                daySlots(date, zone, shift as? String ?: throw ApiFailure(), taken, contract.slotMinutes, now)
            }
        }
    }
}
