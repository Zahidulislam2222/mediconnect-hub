package com.mediconnect.nativeapp

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale

class WorkspaceNavigatorTest {
    private val catalog = WorkspaceTestSupport.catalog()

    private class FakeGateway : WorkspaceGateway {
        val loads = mutableListOf<ResolvedRequest>()
        val performs = mutableListOf<ResolvedRequest>()
        val responses = ArrayDeque<() -> String>()
        var hold: CompletableDeferred<Unit>? = null
        var performHold: CompletableDeferred<Unit>? = null
        override suspend fun load(identity: Identity, request: ResolvedRequest): String {
            loads += request; hold?.await(); return responses.removeFirstOrNull()?.invoke() ?: "{}"
        }
        override suspend fun perform(identity: Identity, request: ResolvedRequest): JSONObject {
            performs += request; performHold?.await(); return JSONObject(responses.removeFirstOrNull()?.invoke() ?: "{}")
        }
    }

    private fun navigator(gateway: FakeGateway, ended: () -> Unit = {}) =
        WorkspaceNavigator(catalog, gateway, CoroutineScope(Dispatchers.Unconfined), { ZoneOffset.UTC }, ended)

    private val patient = WorkspaceTestSupport.identity(Role.PATIENT)
    private fun bookings(vararg rows: String) = "{\"existingBookings\":[${rows.joinToString(",")}]}"
    private fun booking(id: String, status: String = "CONFIRMED", subject: String = patient.subject) =
        "{\"appointmentId\":\"$id\",\"patientId\":\"$subject\",\"doctorName\":\"Test Doctor\",\"status\":\"$status\",\"timeSlot\":\"2026-12-24T09:00:00Z\"}"

    @Test fun destinationLoadsItsViewsWithTheSessionSubject() {
        val gateway = FakeGateway()
        gateway.responses += { bookings(booking("a1")) }
        val nav = navigator(gateway)
        nav.open(patient, "Test Patient", "appointments")
        val state = nav.state.value.views.getValue("0:patientAppointments")
        assertEquals(listOf("a1"), state.rows.map { it.key })
        assertEquals(patient.subject, gateway.loads.single().query["patientId"])
    }

    @Test fun anotherPatientsRowRejectsTheWholeResponse() {
        val gateway = FakeGateway()
        gateway.responses += { bookings(booking("a1"), booking("a2", subject = "another-patient")) }
        val nav = navigator(gateway)
        nav.open(patient, null, "appointments")
        val state = nav.state.value.views.getValue("0:patientAppointments")
        assertTrue(state.rows.isEmpty()); assertEquals("accessDenied", state.error)
    }

    @Test fun roleCannotOpenAnotherRolesDestination() {
        val nav = navigator(FakeGateway())
        nav.open(patient, null, "adminUsers")
        assertNull(nav.state.value.destination)
        nav.open(WorkspaceTestSupport.identity(Role.STAFF), null, "patientSettings")
        assertNull(nav.state.value.destination)
    }

    @Test fun paginationAppendsAndStopsWithoutCursor() {
        val gateway = FakeGateway()
        gateway.responses += { "{\"existingBookings\":[${booking("a1")}],\"lastEvaluatedKey\":{\"id\":\"a1\"}}" }
        gateway.responses += { bookings(booking("a2")) }
        val nav = navigator(gateway)
        nav.open(patient, null, "appointments")
        nav.load("0:patientAppointments", more = true)
        val state = nav.state.value.views.getValue("0:patientAppointments")
        assertEquals(listOf("a1", "a2"), state.rows.map { it.key }); assertNull(state.cursor)
        assertEquals("{\"id\":\"a1\"}", gateway.loads[1].query["startKey"])
    }

    @Test fun notFoundIsEmptyOnlyWhereDeclared() {
        val gateway = FakeGateway()
        gateway.responses += { throw ApiFailure(404) }
        gateway.responses += { "{\"existingBookings\":[]}" }
        gateway.responses += { "{\"outstandingBalance\":0}" }
        gateway.responses += { throw ApiFailure(404) }
        val nav = navigator(gateway)
        nav.open(patient, null, "patientDashboard")
        val views = nav.state.value.views
        assertNull(views.getValue("0:patientLatestVital").error)
        assertEquals("failed", views.getValue("0:patientProfile").error)
    }

    @Test fun confirmedActionPostsOnceAndReloadsFromServer() {
        val gateway = FakeGateway()
        gateway.responses += { bookings(booking("a1")) }
        val nav = navigator(gateway)
        nav.open(patient, null, "appointments")
        val row = nav.state.value.views.getValue("0:patientAppointments").rows.single()
        nav.startAction("0:patientAppointments", "cancelAppointment", row)
        assertEquals(ActionStep.EDIT, nav.state.value.action!!.step)
        assertTrue(gateway.performs.isEmpty())
        gateway.responses += { "{}" }
        gateway.responses += { bookings(booking("a1", "CANCELLED")) }
        nav.submitAction(); nav.submitAction()
        assertEquals(1, gateway.performs.size)
        assertEquals("/appointments/cancel", gateway.performs.single().path)
        assertEquals(ActionStep.DONE, nav.state.value.action!!.step)
        assertEquals("CANCELLED", nav.state.value.views.getValue("0:patientAppointments").rows.single().data.getString("status"))
    }

    @Test fun successIsShownOnlyAfterTheServerReloadConfirmsIt() {
        val gateway = FakeGateway()
        gateway.responses += { bookings(booking("a1")) }
        val nav = navigator(gateway)
        nav.open(patient, null, "appointments")
        val row = nav.state.value.views.getValue("0:patientAppointments").rows.single()
        nav.startAction("0:patientAppointments", "cancelAppointment", row)
        gateway.responses += { "{}" }
        gateway.responses += { throw ApiFailure(500) }
        nav.submitAction()
        assertEquals(1, gateway.performs.size)
        assertEquals(ActionStep.FAILED, nav.state.value.action!!.step); assertEquals("unconfirmed", nav.state.value.action!!.error)
        val view = nav.state.value.views.getValue("0:patientAppointments")
        assertTrue("no stale row stays next to the error", view.rows.isEmpty()); assertEquals("failed", view.error)
    }

    @Test fun failedRefreshClearsRowsSoNoActionRunsOnStaleData() {
        val gateway = FakeGateway()
        gateway.responses += { bookings(booking("a1")) }
        gateway.responses += { throw ApiFailure(503) }
        val nav = navigator(gateway)
        nav.open(patient, null, "appointments")
        nav.load("0:patientAppointments")
        val view = nav.state.value.views.getValue("0:patientAppointments")
        assertTrue(view.rows.isEmpty()); assertNull(view.cursor); assertFalse(view.loaded); assertEquals("failed", view.error)
    }

    @Test fun pickupWithoutTheTypedResultIsNotShownAsDone() {
        val doctor = WorkspaceTestSupport.identity(Role.DOCTOR)
        for ((reply, step) in listOf("{\"message\":\"ok\",\"prescription\":{\"medication\":\"Synthetic\",\"dosage\":\"1\",\"patientName\":\"Test\"}}" to ActionStep.DONE,
            "{\"message\":\"ok\"}" to ActionStep.FAILED)) {
            val gateway = FakeGateway()
            val nav = navigator(gateway)
            nav.open(doctor, null, "pharmacyScan")
            assertTrue(gateway.loads.isEmpty())
            nav.startAction("0:pickupFulfilment", "fulfilPickup", null)
            nav.editActionInput("token", "PICKUP-test")
            gateway.responses += { reply }
            nav.submitAction()
            assertEquals(step, nav.state.value.action!!.step)
            assertEquals("/pharmacy/fulfill", gateway.performs.single().path); assertTrue(gateway.loads.isEmpty())
            if (step == ActionStep.DONE) assertEquals(listOf("medication" to "Synthetic", "dosage" to "1", "patient" to "Test"), nav.state.value.action!!.result)
        }
    }

    @Test fun pagingStopsAtTheDeclaredPageLimit() {
        val gateway = FakeGateway()
        repeat(catalog.maxPages + 2) { page -> gateway.responses += { "{\"existingBookings\":[${booking("a$page")}],\"lastEvaluatedKey\":{\"k\":\"$page\"}}" } }
        val nav = navigator(gateway)
        nav.open(patient, null, "appointments")
        repeat(catalog.maxPages + 1) { nav.load("0:patientAppointments", more = true) }
        val view = nav.state.value.views.getValue("0:patientAppointments")
        assertEquals(catalog.maxPages, gateway.loads.size); assertNull(view.cursor); assertTrue(view.truncated)
    }

    @Test fun pagesOfAnAuditLogAreMergedByTheirIds() {
        val admin = WorkspaceTestSupport.identity(Role.ADMIN)
        val gateway = FakeGateway()
        gateway.responses += { "{\"logs\":[{\"logId\":\"l1\",\"action\":\"A\"},{\"logId\":\"l2\",\"action\":\"B\"}],\"lastEvaluatedKey\":{\"logId\":\"l2\"}}" }
        gateway.responses += { "{\"logs\":[{\"logId\":\"l3\",\"action\":\"C\"}]}" }
        val nav = navigator(gateway)
        nav.open(admin, null, "adminAuditLogs")
        nav.load("0:adminAuditLogList", more = true)
        assertEquals(listOf("l1", "l2", "l3"), nav.state.value.views.getValue("0:adminAuditLogList").rows.map { it.key })
        assertEquals("{\"logId\":\"l2\"}", gateway.loads.last().query["start_key"])
    }

    @Test fun aWriteIsConfirmedByTheViewThatListsTheChangedResource() {
        val doctor = WorkspaceTestSupport.identity(Role.DOCTOR)
        val gateway = FakeGateway()
        gateway.responses += { "{\"prescriptions\":[]}" }
        gateway.responses += { "{\"existingBookings\":[{\"patientId\":\"p1\",\"doctorId\":\"${doctor.subject}\",\"patientName\":\"Test Patient\"}]}" }
        val nav = navigator(gateway)
        nav.open(doctor, "Test Doctor", "prescriptions")
        val row = nav.state.value.views.getValue("0:prescriptionPatients").rows.single()
        nav.startAction("0:prescriptionPatients", "issuePrescription", row)
        catalog.actions.getValue("issuePrescription").inputs.forEach { input ->
            nav.editActionInput(input.name, when (input.kind) { InputKind.NUMBER -> "1"; InputKind.CHOICE -> input.choices.first(); InputKind.DATETIME -> "2026-12-24 09:00"; else -> "Synthetic" })
        }
        gateway.responses += { "{\"prescriptionId\":\"rx1\"}" }
        gateway.responses += { "{\"prescriptions\":[{\"prescriptionId\":\"rx1\",\"medication\":\"Synthetic\",\"doctorId\":\"${doctor.subject}\"}]}" }
        gateway.responses += { "{\"existingBookings\":[{\"patientId\":\"p1\",\"doctorId\":\"${doctor.subject}\",\"patientName\":\"Test Patient\"}]}" }
        nav.submitAction()
        assertEquals(ActionStep.DONE, nav.state.value.action!!.step)
        assertEquals("/prescription", gateway.loads[2].path) // the prescription list was reloaded first
        assertEquals(listOf("rx1"), nav.state.value.views.getValue("0:doctorPrescriptions").rows.map { it.key })
    }

    @Test fun actionConditionIsEnforcedOutsideTheUi() {
        val gateway = FakeGateway()
        gateway.responses += { bookings(booking("a1", "CANCELLED")) }
        val nav = navigator(gateway)
        nav.open(patient, null, "appointments")
        val row = nav.state.value.views.getValue("0:patientAppointments").rows.single()
        nav.startAction("0:patientAppointments", "cancelAppointment", row)
        nav.startAction("0:patientAppointments", "suspendPatient", row)
        assertNull(nav.state.value.action)
    }

    @Test fun failedWriteIsNotRetriedAndUnauthorizedEndsSession() {
        val gateway = FakeGateway()
        gateway.responses += { bookings(booking("a1")) }
        var ended = 0
        val nav = navigator(gateway) { ended++ }
        nav.open(patient, null, "appointments")
        val row = nav.state.value.views.getValue("0:patientAppointments").rows.single()
        nav.startAction("0:patientAppointments", "checkIn", row)
        // No confirmation and no inputs: runs immediately.
        assertEquals(1, gateway.performs.size)
        nav.dismissAction()
        gateway.responses += { throw ApiFailure(500) }
        nav.startAction("0:patientAppointments", "cancelAppointment", row); nav.submitAction()
        assertEquals(ActionStep.FAILED, nav.state.value.action!!.step); assertEquals("actionFailed", nav.state.value.action!!.error)
        assertEquals(2, gateway.performs.size)
        nav.dismissAction()
        gateway.responses += { throw ApiFailure(401) }
        nav.startAction("0:patientAppointments", "cancelAppointment", row); nav.submitAction()
        assertEquals(1, ended); assertNull(nav.state.value.destination)
    }

    @Test fun formValidationBlocksSubmission() {
        val gateway = FakeGateway()
        val admin = WorkspaceTestSupport.identity(Role.ADMIN)
        gateway.responses += { "{\"patients\":[{\"patientId\":\"p1\",\"name\":\"Test\",\"status\":\"ACTIVE\"}]}" }
        gateway.responses += { "{\"doctors\":[]}" }
        val nav = navigator(gateway)
        nav.open(admin, null, "adminUsers")
        val row = nav.state.value.views.getValue("0:adminPatients").rows.single()
        nav.startAction("0:adminPatients", "suspendPatient", row)
        nav.editActionInput("adminReason", "short")
        nav.submitAction()
        assertEquals(setOf("adminReason"), nav.state.value.action!!.invalid)
        assertTrue(gateway.performs.isEmpty())
    }

    @Test fun paymentWithoutProviderFailsSafelyWithoutRequest() {
        val gateway = FakeGateway()
        gateway.responses += { "{\"outstandingBalance\":10}" }
        gateway.responses += { "{\"transactions\":[{\"billId\":\"b1\",\"status\":\"UNPAID\",\"amount\":10}]}" }
        val nav = navigator(gateway)
        nav.open(patient, null, "billing")
        val row = nav.state.value.views.getValue("0:billingTransactions").rows.single()
        nav.startAction("0:billingTransactions", "payBill", row); nav.submitAction()
        assertEquals("paymentUnavailable", nav.state.value.action!!.error)
        assertTrue(gateway.performs.isEmpty())
        nav.payments = PaymentMethodSource { "pm_test_synthetic" }
        nav.dismissAction(); nav.startAction("0:billingTransactions", "payBill", row)
        gateway.responses += { "{\"success\":true,\"status\":\"succeeded\"}" }
        gateway.responses += { "{\"transactions\":[{\"billId\":\"b1\",\"status\":\"PAID\",\"amount\":10}]}" }
        nav.submitAction()
        assertEquals(ActionStep.DONE, nav.state.value.action!!.step)
        assertEquals("pm_test_synthetic", gateway.performs.single().body!!.getString("paymentMethodId"))
    }

    private val bill = "{\"transactions\":[{\"billId\":\"b1\",\"status\":\"UNPAID\",\"amount\":10}]}"

    @Test fun everyBillPaymentOutcomeSaysWhatHappenedToTheMoneyAndReloadsBilling() {
        val cases = listOf<Pair<() -> String, String>>(
            { throw ApiFailure(409, code = "BILL_ALREADY_PAID") } to "answer.billAlreadyPaid",
            { throw ApiFailure(409, code = "BILL_NOT_PAYABLE") } to "answer.billNotPayable",
            { throw ApiFailure(409, code = "PAYMENT_RECONCILIATION_REQUIRED") } to "answer.paymentReconciliation",
            { throw ApiFailure(402, code = "CARD_DECLINED") } to "answer.cardDeclined",
            { throw ApiFailure(503, code = "OUTCOME_UNKNOWN") } to "answer.paymentUnknown",
            { throw ApiFailure(503) } to "answer.paymentUnknown",
            { throw ApiFailure() } to "answer.paymentUnknown",
            { "not json" } to "answer.paymentUnknown",
            { "{\"success\":false,\"status\":\"processing\"}" } to "answer.paymentPending",
            { "{\"success\":false,\"status\":\"requires_action\"}" } to "answer.paymentActionRequired",
            { "{\"success\":false,\"status\":\"new_state\"}" } to "answer.paymentUnknown",
            { "{}" } to "answer.paymentUnknown",
            { throw ApiFailure(400) } to "actionFailed",
        )
        val content = WorkspaceTestSupport.content()
        for ((reply, error) in cases) {
            val gateway = FakeGateway()
            gateway.responses += { "{\"outstandingBalance\":10}" }
            gateway.responses += { bill }
            val nav = navigator(gateway)
            nav.payments = PaymentMethodSource { "pm_test_synthetic" }
            nav.open(patient, null, "billing")
            val row = nav.state.value.views.getValue("0:billingTransactions").rows.single()
            nav.startAction("0:billingTransactions", "payBill", row)
            gateway.responses += reply
            gateway.responses += { "{\"outstandingBalance\":0}" }
            gateway.responses += { bill }
            nav.submitAction()
            assertEquals(ActionStep.FAILED, nav.state.value.action!!.step); assertEquals(error, nav.state.value.action!!.error)
            assertTrue(content.error(error).isNotBlank())
            assertEquals("never charged twice", 1, gateway.performs.size)
            assertEquals("the balance and the bills were read again", 4, gateway.loads.size)
            assertEquals(0, nav.state.value.views.getValue("0:billingSummary").rows.single().data.getInt("outstandingBalance"))
        }
    }

    @Test fun aPaymentBeingSentIsReportedAsInFlight() {
        val gateway = FakeGateway()
        gateway.responses += { "{\"outstandingBalance\":10}" }
        gateway.responses += { bill }
        val nav = navigator(gateway)
        val card = CompletableDeferred<String>()
        gateway.performHold = CompletableDeferred()
        nav.payments = PaymentMethodSource { card.await() }
        nav.open(patient, null, "billing")
        nav.startAction("0:billingTransactions", "payBill", nav.state.value.views.getValue("0:billingTransactions").rows.single())
        assertFalse(nav.paymentInFlight)
        nav.submitAction(); assertFalse("the card is still being read, nothing was sent", nav.paymentInFlight)
        gateway.responses += { "{\"success\":true,\"status\":\"succeeded\"}" }
        card.complete("pm_test_synthetic"); assertTrue(nav.paymentInFlight)
        gateway.performHold!!.complete(Unit)
        assertFalse(nav.paymentInFlight); assertEquals(1, gateway.performs.size)
    }

    @Test fun aCardThatCouldNotBeReadIsNotAnUnknownPayment() {
        val gateway = FakeGateway()
        gateway.responses += { "{\"outstandingBalance\":10}" }
        gateway.responses += { bill }
        val nav = navigator(gateway)
        nav.payments = PaymentMethodSource { throw IllegalStateException("SYNTHETIC") }
        nav.open(patient, null, "billing")
        nav.startAction("0:billingTransactions", "payBill", nav.state.value.views.getValue("0:billingTransactions").rows.single())
        nav.submitAction()
        assertEquals("actionFailed", nav.state.value.action!!.error); assertTrue(gateway.performs.isEmpty())
    }

    @Test fun onlyBillsThatTheServerAcceptsOfferPayment() {
        val rows = listOf("PENDING" to true, "DUE" to true, "UNPAID" to true, "FAILED" to true, "PROCESSING" to false, "PAID" to false,
            "REFUNDED" to false, "CANCELLED" to false)
        val pay = catalog.actions.getValue("payBill")
        for ((status, payable) in rows) assertEquals(status, payable, pay.appliesTo(JSONObject().put("status", status)))
        assertFalse(pay.appliesTo(JSONObject().put("status", "UNPAID").put("reviewReason", "SYNTHETIC")))
        assertFalse(pay.appliesTo(JSONObject()))
    }

    @Test fun anInvalidBillingCursorReadsTheFirstPageOnce() {
        val gateway = FakeGateway()
        val page = "{\"transactions\":[{\"billId\":\"b1\",\"status\":\"PAID\"}],\"lastEvaluatedKey\":{\"billId\":\"b1\"}}"
        gateway.responses += { "{}" }
        gateway.responses += { page }
        val nav = navigator(gateway)
        nav.open(patient, null, "billing")
        gateway.responses += { throw ApiFailure(400, code = ServerCodes.INVALID_CURSOR) }
        gateway.responses += { "{\"transactions\":[{\"billId\":\"b2\",\"status\":\"PAID\"}]}" }
        nav.load("0:billingTransactions", more = true)
        assertEquals("{\"billId\":\"b1\"}", gateway.loads[2].query["startKey"])
        assertNull(gateway.loads[3].query["startKey"]); assertEquals(4, gateway.loads.size)
        val view = nav.state.value.views.getValue("0:billingTransactions")
        assertEquals(listOf("b2"), view.rows.map { it.key }); assertNull(view.error); assertNull(view.cursor)
        // The first page itself is never asked for again after a refusal.
        gateway.responses += { throw ApiFailure(400, code = ServerCodes.INVALID_CURSOR) }
        nav.load("0:billingTransactions")
        assertEquals(5, gateway.loads.size); assertEquals("failed", nav.state.value.views.getValue("0:billingTransactions").error)
    }

    @Test fun visitAndCheckInRefusalsAreExplainedAndTheListIsReadAgain() {
        val doctor = WorkspaceTestSupport.identity(Role.DOCTOR)
        fun visit(status: String) = "{\"existingBookings\":[{\"appointmentId\":\"a1\",\"doctorId\":\"${doctor.subject}\",\"patientName\":\"Test\",\"status\":\"$status\"}]}"
        for ((action, status, code, answer) in listOf(
            listOf("completeVisit", "IN_PROGRESS", "VISIT_NOT_STARTED", "answer.visitNotStarted"),
            listOf("startVisit", "CONFIRMED", "STATUS_NOT_ALLOWED", "answer.visitStatusNotAllowed"))) {
            val gateway = FakeGateway()
            gateway.responses += { visit(status) }
            val nav = navigator(gateway)
            nav.open(doctor, "Test Doctor", "patientQueue")
            gateway.responses += { throw ApiFailure(409, code = code) }
            gateway.responses += { visit(status) }
            nav.startAction("0:doctorQueue", action, nav.state.value.views.getValue("0:doctorQueue").rows.single())
            if (nav.state.value.action!!.step == ActionStep.EDIT) nav.submitAction()
            assertEquals(answer, nav.state.value.action!!.error)
            assertEquals(1, gateway.performs.size); assertEquals(2, gateway.loads.size)
        }
        for ((code, answer) in listOf("NO_SHOW_TOO_EARLY" to "noShowTooEarly", "NO_SHOW_PATIENT_ARRIVED" to "noShowPatientArrived",
            "NO_SHOW_NOT_ELIGIBLE" to "noShowNotEligible", "NO_SHOW_CONFLICT" to "visitChanged", "CHECK_IN_TOO_EARLY" to "checkInTooEarly", "CHECK_IN_CLOSED" to "checkInClosed", "CHECK_IN_NOT_ELIGIBLE" to "checkInNotEligible"))
            assertEquals(answer, catalog.answer(ApiFailure(409, code = code)))
    }

    @Test fun actionsAreOfferedOnlyInTheStatesTheServerAccepts() {
        fun offered(action: String, vararg fields: Pair<String, Any>) =
            catalog.actions.getValue(action).appliesTo(JSONObject().apply { fields.forEach { (key, value) -> put(key, value) } })
        assertTrue(offered("startVisit", "status" to "CONFIRMED")); assertFalse(offered("startVisit", "status" to "WAITING"))
        assertTrue(offered("completeVisit", "status" to "IN_PROGRESS")); assertFalse(offered("completeVisit", "status" to "COMPLETED"))
        assertTrue(offered("markNoShow", "status" to "CONFIRMED", "patientArrived" to false)); assertFalse(offered("markNoShow", "status" to "IN_PROGRESS"))
        assertFalse(offered("markNoShow", "status" to "CONFIRMED", "patientArrived" to true))
        assertTrue(offered("checkIn", "status" to "CONFIRMED")); assertTrue(offered("checkIn", "status" to "IN_PROGRESS", "patientArrived" to false))
        assertFalse(offered("checkIn", "status" to "CONFIRMED", "patientArrived" to true))
        assertTrue(offered("requestRefill", "status" to "DISPENSED", "refillsRemaining" to 2))
        assertFalse(offered("requestRefill", "status" to "DISPENSED", "refillsRemaining" to 0))
        assertFalse(offered("requestRefill", "status" to "DISPENSED")); assertFalse(offered("requestRefill", "status" to "PENDING", "refillsRemaining" to 2))
        assertTrue(offered("pickupCode", "status" to "ISSUED", "paymentStatus" to "PAID"))
        assertFalse(offered("pickupCode", "status" to "ISSUED", "paymentStatus" to "UNPAID"))
        assertFalse("a refill waiting for its bill", offered("pickupCode", "status" to "PENDING", "paymentStatus" to "PAID"))
        assertTrue(offered("denyRefill", "status" to "PENDING")); assertFalse(offered("denyRefill", "status" to "DISPENSED"))
        assertTrue(offered("doctorRefill", "status" to "REFILL_REQUESTED")); assertFalse(offered("doctorRefill", "status" to "ISSUED"))
        assertTrue(offered("cancelPrescription", "status" to "REFILL_REQUESTED")); assertFalse(offered("cancelPrescription", "status" to "CANCELLED"))
    }

    @Test fun refusalsWithoutACodeUseTheCopyOfTheirAction() {
        fun answer(action: String, status: Int, code: String? = null) = catalog.answer(ApiFailure(status, code = code), catalog.actions.getValue(action))
        assertEquals("cancelNotAllowed", answer("cancelAppointment", 400)); assertEquals("visitChanged", answer("cancelAppointment", 409))
        assertEquals("refillNotPossible", answer("requestRefill", 409)); assertEquals("pickupUnpaid", answer("pickupCode", 402))
        assertEquals("prescriptionBlocked", answer("issuePrescription", 409)); assertEquals("prescriptionUnchecked", answer("issuePrescription", 503))
        assertEquals("accountSuspended", answer("cancelAppointment", 403, ServerCodes.ACCOUNT_SUSPENDED))
        assertNull(answer("cancelAppointment", 500)); assertNull(answer("cancelAppointment", 403, "SOMETHING_NEW"))
    }

    @Test fun anIncompleteAuditLogSaysSo() {
        for ((flag, expected) in listOf(",\"complete\":false" to true, ",\"complete\":true" to false, "" to false)) {
            val gateway = FakeGateway()
            gateway.responses += { "{\"logs\":[{\"logId\":\"l1\",\"action\":\"A\"}]$flag}" }
            val nav = navigator(gateway)
            nav.open(WorkspaceTestSupport.identity(Role.ADMIN), null, "adminAuditLogs")
            assertEquals(expected, nav.state.value.views.getValue("0:adminAuditLogList").incomplete)
            assertFalse("the server derives the region from the sign-in", gateway.loads.single().query.keys.any { it.contains("region") })
        }
    }

    @Test fun externalLinksMustBeHttps() {
        val gateway = FakeGateway()
        val nav = navigator(gateway)
        nav.open(patient, null, "subscription")
        gateway.responses += { "{\"url\":\"javascript:alert(1)\"}" }
        nav.startAction("0:subscriptionStatus", "subscriptionPortal", null)
        assertNull(nav.state.value.link); assertEquals(ActionStep.FAILED, nav.state.value.action!!.step)
        nav.dismissAction()
        gateway.responses += { "{\"url\":\"https://billing.example.test/session\"}" }
        nav.startAction("0:subscriptionStatus", "subscriptionPortal", null)
        assertEquals("https://billing.example.test/session", nav.state.value.link)
    }

    @Test fun childViewUsesParentRowAndBackReturns() {
        val gateway = FakeGateway()
        val doctor = WorkspaceTestSupport.identity(Role.DOCTOR)
        gateway.responses += { "{\"existingBookings\":[{\"doctorId\":\"${doctor.subject}\",\"patientId\":\"p1\",\"patientName\":\"Test\"},{\"doctorId\":\"${doctor.subject}\",\"patientId\":\"p1\",\"patientName\":\"Test\"}]}" }
        gateway.responses += { "[]" }
        val nav = navigator(gateway)
        nav.open(doctor, "Test Doctor", "patientRecords")
        val row = nav.state.value.views.getValue("0:recordPatients").rows.single()
        nav.startAction("0:recordPatients", "openPatientRecords", row)
        assertEquals(2, nav.state.value.frames.size)
        assertEquals("p1", gateway.loads.last().body!!.getString("patientId"))
        assertTrue(nav.back()); assertEquals(1, nav.state.value.frames.size)
        assertTrue(nav.back()); assertNull(nav.state.value.destination)
    }

    @Test fun lateResultsAfterCloseAreDiscarded() {
        val gateway = FakeGateway()
        gateway.hold = CompletableDeferred()
        gateway.responses += { bookings(booking("a1")) }
        val nav = navigator(gateway)
        nav.open(patient, null, "appointments")
        nav.close()
        gateway.hold!!.complete(Unit)
        assertTrue(nav.state.value.views.isEmpty())
    }

    @Test fun expiredSessionStartsNothing() {
        val gateway = FakeGateway()
        var ended = 0
        val nav = navigator(gateway) { ended++ }
        nav.open(Identity("test-patient", Role.PATIENT, Instant.now().minusSeconds(1)), null, "appointments")
        assertTrue(gateway.loads.isEmpty()); assertEquals(1, ended)
    }

    @Test fun searchViewsWaitForValidInput() {
        val gateway = FakeGateway()
        val nav = navigator(gateway)
        nav.open(WorkspaceTestSupport.identity(Role.DOCTOR), "Test Doctor", "clinicalTools")
        assertTrue(gateway.loads.isEmpty())
        nav.editViewInput("0:npiValidate", "npi", "12ab")
        nav.search("0:npiValidate")
        assertEquals(setOf("npi"), nav.state.value.views.getValue("0:npiValidate").invalid)
        nav.editViewInput("0:npiValidate", "npi", "1234567890")
        gateway.responses += { "{\"valid\":true}" }
        nav.search("0:npiValidate")
        assertEquals("/doctors/npi/validate/1234567890", gateway.loads.single().path)
    }

    @Test fun formatterShowsOnlyPlainValues() {
        val formatter = WorkspaceFormatter(Locale.US, ZoneOffset.UTC, catalog.currency, "Yes", "No")
        assertEquals("$12.50", formatter.format(12.5, FieldFormat.MONEY))
        assertEquals("Yes", formatter.format(true, FieldFormat.BOOLEAN))
        assertNull(formatter.format(JSONObject(), FieldFormat.TEXT))
        assertEquals("Monday: 09:00-17:00", formatter.format(JSONObject().put("Monday", "09:00-17:00"), FieldFormat.MAP))
        assertTrue(formatter.format("2026-12-24T09:00:00Z", FieldFormat.DATETIME)!!.contains("2026"))
        assertFalse(formatter.format("x".repeat(5000), FieldFormat.TEXT)!!.length > 2000)
    }

    @Test fun inputsAreTypedAndBounded() {
        val specs = catalog.actions.getValue("createTask").inputs
        val (parsed, invalid) = WorkspaceInputs.parse(specs, mapOf("taskTitle" to "Synthetic", "assignedTo" to "s1",
            "priority" to "Urgent", "dueDate" to "2026-12-24 09:30"), ZoneOffset.UTC)
        assertTrue(invalid.isEmpty()); assertEquals("2026-12-24T09:30:00Z", parsed["dueDate"])
        assertEquals(setOf("priority", "dueDate"), WorkspaceInputs.parse(specs, mapOf("taskTitle" to "Synthetic", "assignedTo" to "s1",
            "priority" to "Critical", "dueDate" to "tomorrow"), ZoneOffset.UTC).second)
        assertEquals(setOf("taskTitle"), WorkspaceInputs.parse(specs, mapOf("taskTitle" to "a\nb", "assignedTo" to "s1",
            "priority" to "Low"), ZoneOffset.UTC).second)
        assertThrows(Exception::class.java) { WorkspaceRows.decode("{\"existingBookings\":[1]}", catalog.views.getValue("patientAppointments"), "x", 10) }
    }
}
