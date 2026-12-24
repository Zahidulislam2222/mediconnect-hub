package com.mediconnect.nativeapp

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

class WorkspaceFeaturesTest {
    private val catalog = WorkspaceTestSupport.catalog()
    private val scope = CoroutineScope(Dispatchers.Unconfined)
    private val patient = WorkspaceTestSupport.identity(Role.PATIENT)

    private class Call(val service: String, val path: String, val query: Map<String, String>, val body: JSONObject?, val method: NativeHttpMethod?)
    private class FakeTransport(vararg replies: () -> NativeResponse) : FeatureTransport {
        val calls = mutableListOf<Call>()
        private val queue = ArrayDeque(replies.toList())
        override suspend fun call(identity: Identity, service: String, path: String, query: Map<String, String>,
                                  body: JSONObject?, method: NativeHttpMethod?): NativeResponse {
            calls += Call(service, path, query, body, method); return queue.removeFirst()()
        }
    }
    private fun ok(body: String, status: Int = 200) = { NativeResponse(body.toByteArray(), status, null) }
    private fun fail(status: Int, outcome: NativeFailureOutcome? = null): () -> NativeResponse = { throw ApiFailure(status, outcome) }

    // ---- erasure
    @Test fun erasureReportsEachServerOutcomeAndOnlySignsOutWhenErased() {
        val cases = listOf(
            ok("{\"status\":\"REVIEW_REQUIRED\",\"requestId\":\"req-1\"}", 202) to ErasureStep.REVIEW,
            ok("{\"status\":\"ERASED_WITH_RETENTION\",\"requestId\":\"req-1\"}") to ErasureStep.ERASED,
            fail(409, NativeFailureOutcome.ERASURE_IN_PROGRESS) to ErasureStep.IN_PROGRESS,
            fail(409, NativeFailureOutcome.ERASURE_REQUEST_CHANGED) to ErasureStep.CHANGED,
            fail(503, NativeFailureOutcome.ERASURE_RETRY_REQUIRED) to ErasureStep.RETRY,
            ok("{\"status\":\"ERASED_WITH_RETENTION\"}", 202) to ErasureStep.FAILED,
            ok("{\"status\":\"REVIEW_REQUIRED\"}", 202) to ErasureStep.FAILED,
            fail(500) to ErasureStep.FAILED,
        )
        for ((reply, expected) in cases) {
            var erased = 0
            val transport = FakeTransport(reply)
            val controller = ErasureController(transport, catalog.erasure, scope) { erased++ }
            controller.open(patient)
            controller.submit("delete", "DELETE")
            assertTrue(transport.calls.isEmpty())
            controller.submit("DELETE", "DELETE")
            assertEquals(expected, controller.state.value.step)
            assertEquals(if (expected == ErasureStep.ERASED) 1 else 0, erased)
            assertEquals(NativeHttpMethod.DELETE, transport.calls.single().method); assertNull(transport.calls.single().body)
            assertEquals("/me", transport.calls.single().path)
        }
    }

    @Test fun erasureIsPatientOnly() {
        val transport = FakeTransport()
        val controller = ErasureController(transport, catalog.erasure, scope) {}
        controller.open(WorkspaceTestSupport.identity(Role.DOCTOR))
        controller.submit("DELETE", "DELETE")
        assertTrue(transport.calls.isEmpty())
    }

    // ---- messaging
    @Test fun messagingUsesOwnAppointmentsAndRejectsForeignRows() {
        val own = "{\"existingBookings\":[{\"patientId\":\"${patient.subject}\",\"doctorId\":\"d1\",\"doctorName\":\"Test Doctor\"}," +
            "{\"patientId\":\"${patient.subject}\",\"doctorId\":\"d1\",\"doctorName\":\"Test Doctor\"}]}"
        assertEquals(listOf(Counterpart("d1", "Test Doctor")), MessagingController.counterparts(own, patient, catalog.messaging))
        val foreign = "{\"existingBookings\":[{\"patientId\":\"another\",\"doctorId\":\"d1\"}]}"
        assertThrows(ApiFailure::class.java) { MessagingController.counterparts(foreign, patient, catalog.messaging) }
        val history = MessagingController.history("[{\"senderId\":\"d1\",\"text\":\"Hi\",\"timestamp\":\"2026-12-01T10:00:00Z\"}," +
            "{\"senderId\":\"${patient.subject}\",\"text\":\"Hello\",\"timestamp\":\"2026-12-01T09:00:00Z\"},{\"senderId\":\"d1\"}]", patient, catalog.messaging)
        assertEquals(listOf(true, false), history.map { it.mine })
    }

    @Test fun aFailedBackgroundPollKeepsTheThreadButARequestedRefreshClearsIt() {
        val own = "{\"existingBookings\":[{\"patientId\":\"${patient.subject}\",\"doctorId\":\"d1\",\"doctorName\":\"Test Doctor\"}]}"
        val thread = "[{\"senderId\":\"d1\",\"text\":\"Hi\",\"timestamp\":\"2026-12-01T10:00:00Z\"}]"
        val transport = FakeTransport(ok(own), ok(thread), fail(503), fail(503))
        val controller = MessagingController(transport, catalog.messaging, scope)
        controller.open(patient); controller.select(controller.state.value.counterparts.single())
        assertEquals(1, controller.state.value.messages.size)
        controller.refresh(quiet = true)
        assertEquals(1, controller.state.value.messages.size); assertEquals("failed", controller.state.value.error)
        controller.refresh()
        assertTrue(controller.state.value.messages.isEmpty()); assertEquals("failed", controller.state.value.error)
        controller.close()
    }

    @Test fun sendingPostsTheRouteEventOnceAndNeverRetries() {
        val transport = FakeTransport(ok("{\"existingBookings\":[{\"patientId\":\"${patient.subject}\",\"doctorId\":\"d1\",\"doctorName\":\"Dr\"}]}"),
            ok("[]"), fail(500))
        val controller = MessagingController(transport, catalog.messaging, scope)
        controller.open(patient)
        controller.select(controller.state.value.counterparts.single())
        controller.send("  Synthetic question  ")
        controller.close()
        val send = transport.calls[2]
        assertEquals("/chat/ws-event", send.path)
        // The body the HTTP route validates; the WebSocket shape (routeKey, body.text) is refused there with 400.
        assertEquals(setOf("type", "recipientId", "content", "messageId"), send.body!!.keys().asSequence().toSet())
        assertEquals("message", send.body.getString("type")); assertEquals("d1", send.body.getString("recipientId"))
        assertEquals("Synthetic question", send.body.getString("content"))
        assertTrue(send.body.getString("messageId").matches(Regex("[A-Za-z0-9_-]{8,64}")))
        assertEquals(3, transport.calls.size)
    }

    @Test fun sendingTheSameTextAgainRepeatsItsIdUntilItIsConfirmed() {
        val ids = ArrayDeque(listOf("message-1", "message-2", "message-3"))
        val transport = FakeTransport(ok("{\"existingBookings\":[{\"patientId\":\"${patient.subject}\",\"doctorId\":\"d1\",\"doctorName\":\"Dr\"}]}"),
            ok("[]"), fail(500), ok("{}"), ok("[]"), ok("{}"), ok("[]"), { throw ApiFailure(403, code = ServerCodes.ACCOUNT_SUSPENDED) }, fail(400))
        val controller = MessagingController(transport, catalog.messaging, scope) { ids.removeFirst() }
        controller.open(patient); controller.select(controller.state.value.counterparts.single())
        fun sentId() = transport.calls.last { it.path == "/chat/ws-event" }.body!!.getString("messageId")
        controller.send("Same text")
        assertEquals("sendUnconfirmed", controller.state.value.error); assertEquals("Same text", controller.state.value.unsent); assertEquals(1, controller.state.value.failedSends); assertEquals("message-1", sentId())
        controller.send("Same text")
        assertNull(controller.state.value.error); assertNull(controller.state.value.unsent); assertEquals("message-1", sentId())
        controller.send("Same text"); assertEquals("message-2", sentId())
        controller.send("Next"); assertEquals("message-3", sentId()); assertEquals("suspended", controller.state.value.error)
        controller.send("Next"); assertEquals("message-3", sentId()); assertEquals("sendFailed", controller.state.value.error)
        assertEquals("Next", controller.state.value.unsent); assertEquals(3, controller.state.value.failedSends)
        controller.close()
    }

    @Test fun aRepeatedAnswerIsANewMessageOnceTheFirstOneIsShown() {
        val ids = ArrayDeque(listOf("message-1", "message-2"))
        val stored = "[{\"senderId\":\"${patient.subject}\",\"recipientId\":\"d1\",\"text\":\"Yes\",\"timestamp\":\"2026-12-24T09:00:00Z\"}]"
        val transport = FakeTransport(ok("{\"existingBookings\":[{\"patientId\":\"${patient.subject}\",\"doctorId\":\"d1\",\"doctorName\":\"Dr\"}]}"),
            ok("[]"), fail(500), ok("[]"), ok(stored), ok("{}"), ok(stored))
        val controller = MessagingController(transport, catalog.messaging, scope) { ids.removeFirst() }
        controller.open(patient); controller.select(controller.state.value.counterparts.single())
        fun sentId() = transport.calls.last { it.path == "/chat/ws-event" }.body!!.getString("messageId")
        controller.send("Yes"); assertEquals("message-1", sentId())
        controller.refresh(); controller.refresh()
        assertEquals(listOf("Yes"), controller.state.value.messages.map { it.text })
        controller.send("Yes"); assertEquals("message-2", sentId())
        controller.close()
    }

    // ---- assistant
    @Test fun assistantKeepsOneSessionAndReportsLimits() {
        val transport = FakeTransport(ok("{\"sessionId\":\"s-1\",\"message\":\"Hello, I am an AI assistant.\",\"remaining\":5}"),
            ok("{\"sessionId\":\"s-1\",\"message\":\"Synthetic answer\",\"remaining\":4}"), fail(429))
        val controller = AssistantController(transport, catalog.assistant, scope)
        controller.open(patient); controller.start()
        assertTrue(transport.calls[0].body!!.isNull("message"))
        controller.send("How do I book?")
        assertEquals("s-1", transport.calls[1].body!!.getString("sessionId"))
        assertEquals(4, controller.state.value.remaining)
        controller.send("Again?")
        assertEquals("limit", controller.state.value.error)
        assertEquals(listOf(false, true, false, true), controller.state.value.turns.map { it.mine })
    }

    @Test fun assistantRejectsSwitchedSessionsAndMalformedReplies() {
        for (second in listOf("{\"sessionId\":\"s-2\",\"message\":\"x\"}", "{\"sessionId\":\"s-1\"}", "[]")) {
            val transport = FakeTransport(ok("{\"sessionId\":\"s-1\",\"message\":\"Hi\"}"), ok(second))
            val controller = AssistantController(transport, catalog.assistant, scope)
            controller.open(patient); controller.start(); controller.send("Question")
            assertEquals("failed", controller.state.value.error)
        }
    }

    // ---- symptoms
    @Test fun symptomResultsAreStrictlyDecoded() {
        val risks = catalog.symptomRisks
        assertEquals(SymptomResult("Low", "Rest and fluids."), SymptomController.decode(
            "{\"success\":true,\"status\":\"available\",\"analysis\":{\"risk\":\"Low\",\"reason\":\"Rest and fluids.\"}}", risks, catalog.limits.text))
        assertEquals("Rest", SymptomController.decode(
            "{\"success\":true,\"status\":\"available\",\"analysis\":{\"risk\":\"Low\",\"reason\":\"Rest and fluids.\"}}", risks, 4)!!.reason)
        for (body in listOf("{\"success\":false,\"status\":\"available\",\"analysis\":{\"risk\":\"Low\",\"reason\":\"x\"}}",
            "{\"success\":true,\"status\":\"available\",\"analysis\":{\"risk\":\"Fine\",\"reason\":\"x\"}}",
            "{\"success\":true,\"status\":\"unavailable\"}", "<html>")) assertNull(SymptomController.decode(body, risks, catalog.limits.text))
        val transport = FakeTransport(ok("{\"success\":true,\"status\":\"available\",\"analysis\":{\"risk\":\"High\",\"reason\":\"See a clinician.\"}}"))
        val controller = SymptomController(transport, catalog.symptoms, risks, scope)
        controller.open(WorkspaceTestSupport.identity(Role.DOCTOR)); controller.check("headache")
        assertTrue(transport.calls.isEmpty())
        controller.open(patient); controller.check(" headache ")
        assertEquals("headache", transport.calls.single().body!!.getString("text"))
        assertEquals("High", controller.state.value.result!!.risk)
    }

    // ---- booking (expected values follow the web's bookingSlots in src/lib/booking-availability.ts)
    private fun week(vararg days: Pair<String, String>) = JSONObject().also { schedule ->
        listOf("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday").forEach { schedule.put(it, "OFF") }
        days.forEach { (day, shift) -> schedule.put(day, shift) }
    }
    private val schedule = JSONObject().put("timezone", "America/New_York").put("schedule", week("Thursday" to "09:00-10:30"))
    private val newYork = ZoneId.of("America/New_York")

    @Test fun slotsFollowTheDoctorsTimeZoneAndSkipTakenAndPast() {
        val now = Instant.parse("2026-12-24T14:10:00Z") // 09:10 in New York, Thursday
        val taken = listOf(Instant.parse("2026-12-24T15:00:00Z"))
        val slots = BookingController.slots(schedule, taken, catalog.booking, now)
        val firstDay = slots.filter { it.atZone(newYork).toLocalDate().toString() == "2026-12-24" }
        assertEquals(listOf("2026-12-24T14:30:00Z"), firstDay.map { it.toString() })
        assertEquals(listOf("2026-12-31T14:00:00Z", "2026-12-31T14:30:00Z", "2026-12-31T15:00:00Z"),
            slots.filter { it.atZone(newYork).toLocalDate().toString() == "2026-12-31" }.map { it.toString() })
        assertTrue(slots.all { it.isAfter(now) })
        assertThrows(ApiFailure::class.java) { BookingController.slots(JSONObject().put("timezone", "Mars/Base").put("schedule", week()), emptyList(), catalog.booking, now) }
    }

    @Test fun aBookingHidesEverySlotItOverlapsNotOnlyItsExactStart() {
        val day = java.time.LocalDate.parse("2026-12-31")
        val taken = listOf(Instant.parse("2026-12-31T14:15:00Z")) // 09:15 New York
        assertEquals(listOf("2026-12-31T15:00:00Z"),
            BookingController.daySlots(day, newYork, "09:00-10:30", taken, 30, Instant.EPOCH).map { it.toString() })
    }

    @Test fun clockChangesNeverOfferSkippedOrRepeatedTimes() {
        // 2026-11-01 New York repeats 01:00-01:59; 2026-03-08 skips 02:00-02:59.
        val back = BookingController.daySlots(java.time.LocalDate.parse("2026-11-01"), newYork, "00:00-03:00", emptyList(), 30, Instant.EPOCH)
        assertEquals(listOf("00:00", "00:30", "02:00", "02:30"), back.map { it.atZone(newYork).toLocalTime().toString() })
        val forward = BookingController.daySlots(java.time.LocalDate.parse("2026-03-08"), newYork, "01:00-04:00", emptyList(), 30, Instant.EPOCH)
        assertEquals(listOf("01:00", "01:30", "03:00", "03:30"), forward.map { it.atZone(newYork).toLocalTime().toString() })
    }

    @Test fun shiftsAndOccupiedTimesAreReadStrictlyAsOnTheWeb() {
        val day = java.time.LocalDate.parse("2026-12-31")
        assertEquals(listOf("23:00"), BookingController.daySlots(day, newYork, "23:00-23:59", emptyList(), 30, Instant.EPOCH)
            .map { it.atZone(newYork).toLocalTime().toString() })
        assertTrue(BookingController.daySlots(day, newYork, "OFF", emptyList(), 30, Instant.EPOCH).isEmpty())
        for (bad in listOf("22:00-24:00", "10:00-09:00", "09:00", "9:00-10:00", "09:00-10:00-11:00")) {
            assertThrows(bad, ApiFailure::class.java) { BookingController.daySlots(day, newYork, bad, emptyList(), 30, Instant.EPOCH) }
        }
        // A weekday missing from the schedule offers no slots on that day only (the web fails just that date).
        val missingDay = JSONObject().put("timezone", "America/New_York")
            .put("schedule", week("Thursday" to "09:00-10:30", "Sunday" to "09:00-10:00").also { it.remove("Monday") })
        val partial = BookingController.slots(missingDay, emptyList(), catalog.booking, Instant.parse("2026-12-24T14:10:00Z"))
        assertTrue(partial.none { it.atZone(newYork).dayOfWeek == java.time.DayOfWeek.MONDAY })
        assertTrue(partial.any { it.atZone(newYork).dayOfWeek == java.time.DayOfWeek.SUNDAY })
        val notText = JSONObject().put("timezone", "America/New_York").put("schedule", week().put("Monday", 9))
        assertThrows(ApiFailure::class.java) { BookingController.slots(notText, emptyList(), catalog.booking, Instant.parse("2026-12-24T14:10:00Z")) }
        for (row in listOf("{\"status\":\"CONFIRMED\",\"timeSlot\":\"not a time\"}", "{\"status\":\"CONFIRMED\",\"timeSlot\":\"2026-12-24T15:00:00\"}",
            "{\"timeSlot\":\"2026-12-24T15:00:00Z\"}", "{\"status\":\"CONFIRMED\"}")) {
            assertThrows(row, ApiFailure::class.java) { BookingController.takenSlots(JSONObject("{\"existingBookings\":[$row]}"), catalog.booking) }
        }
    }

    @Test fun cancelledBookingsFreeTheirSlot() {
        val body = JSONObject("{\"existingBookings\":[{\"timeSlot\":\"2026-12-24T15:00:00Z\",\"status\":\"CANCELLED\"}," +
            "{\"status\":\"booked\",\"resource\":{\"start\":\"2026-12-24T15:30:00+00:00\"}}]}")
        assertEquals(listOf(Instant.parse("2026-12-24T15:30:00Z")), BookingController.takenSlots(body, catalog.booking))
    }

    @Test fun theClinicianZoneIsShownOnlyForTheChosenClinician() {
        val transport = FakeTransport(ok("{\"doctors\":[{\"doctorId\":\"d1\",\"name\":\"Test Doctor\"}]}"),
            ok(schedule.toString()), ok("{\"existingBookings\":[]}"))
        val controller = BookingController(transport, catalog.booking, scope, { null }, { true }, { Instant.parse("2026-12-24T14:10:00Z") })
        controller.open(patient); controller.choose(controller.state.value.doctors.single())
        assertEquals(newYork, controller.state.value.zone)
        controller.back()
        assertNull(controller.state.value.zone)
    }

    @Test fun bookingWithoutPaymentProviderSendsNothing() {
        val transport = FakeTransport(ok("{\"doctors\":[{\"doctorId\":\"d1\",\"name\":\"Test Doctor\"}]}"),
            ok(schedule.toString()), ok("{\"existingBookings\":[]}"))
        var booked = 0
        val controller = BookingController(transport, catalog.booking, scope, { null }, { booked++; true }, { Instant.parse("2026-12-24T14:10:00Z") })
        controller.open(patient)
        controller.choose(controller.state.value.doctors.single())
        assertEquals("/doctors/d1/schedule", transport.calls[1].path)
        assertEquals("d1", transport.calls[2].query["doctorId"])
        controller.pick(controller.state.value.slots.first())
        controller.confirm()
        assertEquals(BookingStep.PAYMENT_UNAVAILABLE, controller.state.value.step)
        assertEquals(3, transport.calls.size); assertEquals(0, booked)
    }

    @Test fun bookingIsShownOnlyAfterTheAppointmentListReloads() {
        for ((case, step) in listOf(Pair(ok("{\"id\":\"a1\"}"), true) to BookingStep.BOOKED, Pair(ok("{\"id\":\"a1\"}"), false) to BookingStep.UNCONFIRMED,
            Pair(fail(500), true) to BookingStep.FAILED)) {
            val (reply, reloads) = case
            val transport = FakeTransport(ok("{\"doctors\":[{\"doctorId\":\"d1\",\"name\":\"Test Doctor\"}]}"),
                ok(schedule.toString()), ok("{\"existingBookings\":[]}"), reply)
            var reloaded = 0
            val controller = BookingController(transport, catalog.booking, scope, { PaymentMethodSource { "pm_test_synthetic" } },
                { reloaded++; reloads }, { Instant.parse("2026-12-24T14:10:00Z") })
            controller.open(patient)
            controller.choose(controller.state.value.doctors.single())
            val slot = controller.state.value.slots.first()
            controller.pick(slot); controller.confirm()
            val body = transport.calls.last().body!!
            assertEquals(slot.toString(), body.getString("timeSlot")); assertEquals("pm_test_synthetic", body.getString("paymentToken"))
            assertEquals(step, controller.state.value.step)
            assertEquals(4, transport.calls.size) // never retried
            assertEquals(if (step == BookingStep.BOOKED || step == BookingStep.UNCONFIRMED) 1 else 0, reloaded)
        }
    }

    private fun confirming(vararg replies: () -> NativeResponse, payment: PaymentMethodSource = PaymentMethodSource { "pm_test_synthetic" }): Pair<FakeTransport, BookingController> {
        val transport = FakeTransport(ok("{\"doctors\":[{\"doctorId\":\"d1\",\"name\":\"Test Doctor\"}]}"), ok(schedule.toString()), ok("{\"existingBookings\":[]}"), *replies)
        val controller = BookingController(transport, catalog.booking, scope, { payment }, { true }, { Instant.parse("2026-12-24T14:10:00Z") }, { catalog.answer(it) })
        controller.open(patient); controller.choose(controller.state.value.doctors.single())
        controller.pick(controller.state.value.slots.first()); controller.confirm()
        return transport to controller
    }

    @Test fun bookingFailuresSayWhetherMoneyMayHaveMoved() {
        for ((status, code, answer) in listOf(Triple(402, "CARD_DECLINED", "cardDeclined"), Triple(402, "PAYMENT_NOT_TAKEN", "paymentNotTaken"),
            Triple(503, "PAYMENT_UNAVAILABLE", "paymentUnavailable"), Triple(502, "PAYMENT_OUTCOME_UNKNOWN", "paymentUnknown"),
            Triple(500, null, "paymentUnknown"), Triple(null, null, "paymentUnknown"), Triple(403, "ACCOUNT_SUSPENDED", "accountSuspended"),
            Triple(403, null, null))) {
            val (transport, controller) = confirming({ throw ApiFailure(status, code = code) })
            assertEquals(BookingStep.FAILED, controller.state.value.step); assertEquals("$status $code", answer, controller.state.value.answer)
            assertEquals(4, transport.calls.size)
        }
        val (transport, controller) = confirming(payment = { throw IllegalStateException("SYNTHETIC") })
        assertEquals(BookingStep.FAILED, controller.state.value.step); assertNull("no request, so no charge", controller.state.value.answer)
        assertEquals(3, transport.calls.size)
    }

    @Test fun aTakenTimeReadsTheFreeTimesAgainWithoutBookingAgain() {
        val first = "{\"existingBookings\":[{\"status\":\"CONFIRMED\",\"timeSlot\":\"2026-12-24T14:30:00Z\"}]}"
        val (transport, controller) = confirming({ throw ApiFailure(409, code = "SLOT_NOT_AVAILABLE") }, ok(schedule.toString()), ok(first))
        val state = controller.state.value
        assertEquals(BookingStep.SLOTS, state.step); assertTrue(state.taken); assertNull(state.slot); assertNull(state.error)
        assertTrue(state.slots.isNotEmpty()); assertFalse(Instant.parse("2026-12-24T14:30:00Z") in state.slots)
        assertEquals(1, transport.calls.count { it.body != null }); assertEquals(6, transport.calls.size)
        controller.pick(state.slots.first()); assertFalse(controller.state.value.taken)
    }

    @Test fun availabilityWithARepeatedCursorOffersNoSlots() {
        val page = ok("{\"existingBookings\":[],\"lastEvaluatedKey\":{\"k\":\"same\"}}")
        val transport = FakeTransport(ok("{\"doctors\":[{\"doctorId\":\"d1\",\"name\":\"Test Doctor\"}]}"), ok(schedule.toString()), page, page)
        val controller = BookingController(transport, catalog.booking, scope, { null }, { true })
        controller.open(patient); controller.choose(controller.state.value.doctors.single())
        assertEquals("failed", controller.state.value.error); assertTrue(controller.state.value.slots.isEmpty())
        assertEquals(4, transport.calls.size)
    }

    @Test fun availabilityThatDoesNotFinishWithinThePageLimitOffersNoSlots() {
        val limit = catalog.booking.maxAvailabilityPages
        val pages = (1..limit).map { ok("{\"existingBookings\":[],\"lastEvaluatedKey\":{\"k\":\"page-$it\"}}") }
        val transport = FakeTransport(ok("{\"doctors\":[{\"doctorId\":\"d1\",\"name\":\"Test Doctor\"}]}"), ok(schedule.toString()), *pages.toTypedArray())
        val controller = BookingController(transport, catalog.booking, scope, { null }, { true })
        controller.open(patient); controller.choose(controller.state.value.doctors.single())
        assertEquals("failed", controller.state.value.error); assertTrue(controller.state.value.slots.isEmpty())
        assertEquals(2 + limit, transport.calls.size)
        assertEquals("{\"k\":\"page-${limit - 1}\"}", transport.calls.last().query["startKey"])
    }

    // ---- avatar
    private val jpeg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 1, 2, 3)
    private class FakeStorage : AvatarStorage {
        var key: String? = null
        override suspend fun put(key: String, bytes: ByteArray, contentType: String, tagging: String) {
            this.key = key; assertEquals("image/jpeg", contentType); assertEquals("DataType=Biometric", tagging)
        }
    }
    private val contract = MobileContract(JSONObject(WorkspaceTestSupport.resource("mobile-contract.json")),
        JSONObject(WorkspaceTestSupport.resource("session-policy.json")))

    @Test fun avatarUploadsWritesProfileAndConfirmsByReadback() {
        for ((readback, expected) in listOf("signed/patient/${patient.subject}/profile_picture.jpg?x" to AvatarStep.SAVED, "old.png" to AvatarStep.FAILED)) {
            val storage = FakeStorage()
            val transport = FakeTransport(ok("{}"), ok(JSONObject().put("patientId", patient.subject).put("avatar", readback).toString()))
            val controller = AvatarController(storage, transport, catalog.avatar, contract.profiles[Role.PATIENT], contract.patientSettings.updatePath, scope)
            controller.open(patient)
            val bytes = jpeg.copyOf()
            controller.upload(bytes, "image/jpeg")
            assertEquals("patient/${patient.subject}/profile_picture.jpg", storage.key)
            assertEquals(NativeHttpMethod.PUT, transport.calls[0].method)
            assertEquals("/patients/${patient.subject}", transport.calls[0].path)
            assertEquals(storage.key, transport.calls[0].body!!.getString("avatar"))
            assertEquals(expected, controller.state.value.step)
            assertTrue(bytes.all { it == 0.toByte() })
        }
    }

    @Test fun avatarRejectsWrongTypesSizesAndDisguisedFiles() {
        val storage = FakeStorage()
        val controller = AvatarController(storage, FakeTransport(), catalog.avatar, contract.profiles[Role.PATIENT], contract.patientSettings.updatePath, scope)
        controller.open(patient)
        for ((bytes, declared) in listOf("<svg/>".toByteArray() to "image/svg+xml", jpeg to "image/png",
            ByteArray(catalog.avatar.maxBytes + 1).also { jpeg.copyInto(it) } to "image/jpeg", "GIF89a....".toByteArray() to null)) {
            controller.upload(bytes, declared)
            assertEquals(AvatarStep.REJECTED, controller.state.value.step)
        }
        assertNull(storage.key)
        val unavailable = AvatarController(null, FakeTransport(), catalog.avatar, contract.profiles[Role.PATIENT], contract.patientSettings.updatePath, scope)
        unavailable.open(patient); assertEquals(AvatarStep.UNAVAILABLE, unavailable.state.value.step)
    }

    /** AWS published SigV4 example (S3 "PUT Object", signature-v4 header-based authentication). */
    @Test fun sigV4MatchesTheAwsDocumentedExample() {
        val credentials = TemporaryCredentials("AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", null)
        val payload = "Welcome to Amazon S3.".toByteArray()
        val headers = AwsSigV4.sign("PUT", "https://examplebucket.s3.amazonaws.com/test%24file.text".toHttpUrl(),
            mapOf("date" to "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class" to "REDUCED_REDUNDANCY"),
            AwsSigV4.hex(AwsSigV4.sha256(payload)), credentials, "us-east-1", "s3", Instant.parse("2013-05-24T00:00:00Z"))
        assertEquals("AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
            "SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class, " +
            "Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd", headers["authorization"])
        assertFalse(headers.containsKey("x-amz-security-token"))
        val withToken = AwsSigV4.sign("PUT", "https://examplebucket.s3.amazonaws.com/a".toHttpUrl(), emptyMap(), "x",
            TemporaryCredentials("A", "B", "token"), "us-east-1", "s3", Instant.EPOCH)
        assertEquals("token", withToken["x-amz-security-token"])
        assertTrue(withToken.getValue("authorization").contains("x-amz-security-token"))
    }

    @Test fun avatarSignatureContentSniffing() {
        assertEquals("image/jpeg", AvatarController.imageType(jpeg))
        assertEquals("image/png", AvatarController.imageType(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0)))
        assertNull(AvatarController.imageType(byteArrayOf(0x47, 0x49, 0x46)))
        assertNull(AvatarController.imageType(ByteArray(0)))
    }
}
