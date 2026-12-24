package com.mediconnect.nativeapp

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.ZoneOffset
import java.util.concurrent.TimeUnit

/** Every declared view and action produces a well-formed request over HTTPS in both regions. */
class WorkspaceTransportTest {
    private val server = MockWebServer()
    private val catalog = WorkspaceTestSupport.catalog()
    @Before fun start() = WorkspaceTestSupport.startHttps(server)
    @After fun stop() = server.shutdown()

    private val row = JSONObject().put("appointmentId", "test-appointment").put("billId", "test-bill")
        .put("prescriptionId", "test-rx").put("patientId", "test-other-patient").put("patientName", "Test Patient")
        .put("doctorId", "test-doctor").put("id", "test-id").put("shiftId", "test-shift").put("taskId", "test-task")
        .put("priority", "Medium").put("status", "OPEN").put("notes", "Synthetic note")
    private val parent = JSONObject().put("patientId", "test-parent-patient")
    private fun sampleInputs(specs: List<InputSpec>) = WorkspaceInputs.parse(specs, specs.associate { input ->
        input.name to when {
            input.kind == InputKind.CHOICE -> input.choices.first()
            input.kind == InputKind.NUMBER -> "3"
            input.kind == InputKind.DATETIME -> "2026-12-24 09:30"
            input.name == "npi" -> "1234567890"
            input.name == "state" -> "NY"
            input.name == "ndc" -> "0002-1433"
            else -> "Synthetic value for testing"
        }
    }, ZoneOffset.UTC).also { assertTrue(it.second.toString(), it.second.isEmpty()) }.first

    @Test fun everyViewRequestIsWellFormedInBothRegions() = runBlocking {
        for (region in listOf("US", "EU")) for (view in catalog.views.values) {
            val role = catalog.destinations.firstOrNull { view.id in it.views }?.roles?.first() ?: Role.DOCTOR
            val identity = WorkspaceTestSupport.identity(role)
            val request = WorkspaceBindings.view(view, BindingContext(identity, "Test Doctor", null, parent, sampleInputs(view.inputs)), null)
            server.enqueue(MockResponse().setBody("{}"))
            WorkspaceApi(WorkspaceTestSupport.api(server, identity, region)).load(identity, request)
            val sent = server.takeRequest(2, TimeUnit.SECONDS)!!
            assertEquals(view.id, view.method.name, sent.method)
            assertEquals("Bearer test-token", sent.getHeader("Authorization"))
            assertEquals(region, sent.getHeader("x-user-region"))
            assertTrue(view.id, sent.requestUrl!!.encodedPath.startsWith("/") && !sent.requestUrl!!.encodedPath.contains(".."))
            view.query.forEach { (key, binding) ->
                if (binding == Binding.Subject) assertEquals(identity.subject, sent.requestUrl!!.queryParameter(key))
            }
            if (view.method == NativeHttpMethod.POST) assertTrue(JSONObject(sent.body.readUtf8()).length() > 0)
        }
    }

    @Test fun everyActionRequestIsWellFormed() = runBlocking {
        for (action in catalog.actions.values.filter { it.kind != ActionKind.OPEN }) {
            val identity = WorkspaceTestSupport.identity(Role.DOCTOR, "test-subject")
            val context = BindingContext(identity, "Test Doctor", row, parent, sampleInputs(action.inputs), "pm_test_synthetic")
            val request = WorkspaceBindings.action(action, context)
            server.enqueue(MockResponse().setBody("{\"url\":\"https://example.test/portal\",\"downloadUrl\":\"https://example.test/receipt\"}"))
            WorkspaceApi(WorkspaceTestSupport.api(server, identity)).perform(identity, request)
            val sent = server.takeRequest(2, TimeUnit.SECONDS)!!
            assertEquals(action.id, action.method!!.name, sent.method)
            val body = sent.body.readUtf8()
            if (action.method == NativeHttpMethod.GET || action.method == NativeHttpMethod.DELETE) assertEquals(action.id, "", body)
            else JSONObject(body).let { json ->
                action.body!!.forEach { (key, binding) ->
                    when (binding) {
                        Binding.Subject -> assertEquals(identity.subject, json.getString(key))
                        Binding.PaymentMethod -> assertEquals("pm_test_synthetic", json.getString(key))
                        is Binding.Flag -> assertEquals(binding.value, json.getBoolean(key))
                        else -> assertTrue("${action.id}.$key", json.has(key))
                    }
                }
            }
        }
    }

    @Test fun aRefusalKeepsItsCodeButNeverTheServersText() = runBlocking {
        val patient = WorkspaceTestSupport.identity(Role.PATIENT)
        val closed = mutableListOf<String>()
        val api = WorkspaceTestSupport.api(server, patient, onAccountClosing = { closed += it })
        for ((status, body, code) in listOf(
            Triple(402, "{\"code\":\"CARD_DECLINED\",\"error\":\"Card refused\"}", "CARD_DECLINED"),
            Triple(403, "{\"error\":\"ACCOUNT_SUSPENDED\",\"message\":\"Text\"}", "ACCOUNT_SUSPENDED"),
            Triple(409, "{\"error\":\"Only a refill that is awaiting payment can be declined.\"}", null),
            Triple(409, "{\"message\":\"SLOT_NOT_AVAILABLE\"}", null), Triple(500, "<html>", null), Triple(500, "[\"BILL_NOT_PAYABLE\"]", null),
            Triple(400, "{\"code\":\"${"A_".repeat(40)}B\"}", null))) {
            server.enqueue(MockResponse().setResponseCode(status).setBody(body))
            val failure = runCatching { api.request(patient, "patient", "/me", emptyMap(), null) }.exceptionOrNull() as ApiFailure
            assertEquals(status, failure.status); assertEquals(body, code, failure.code); assertEquals("REQUEST_UNAVAILABLE", failure.message)
        }
        assertTrue(closed.isEmpty())
        server.enqueue(MockResponse().setResponseCode(403).setBody("{\"code\":\"ACCOUNT_CLOSING\",\"error\":\"Text\"}"))
        assertThrows(ApiFailure::class.java) { runBlocking { api.request(patient, "patient", "/me", emptyMap(), null) } }
        assertEquals(listOf(patient.subject), closed)
    }

    @Test fun specificRequestsMatchTheWebContract() {
        val patient = WorkspaceTestSupport.identity(Role.PATIENT)
        val care = WorkspaceBindings.view(catalog.views.getValue("patientCareTeam"), BindingContext(patient, null, null, null, emptyMap()), null)
        assertEquals("PATIENT#test-patient", care.query["entityId"])
        val records = WorkspaceBindings.view(catalog.views.getValue("patientRecords"), BindingContext(patient, null, null, null, emptyMap()), null)
        assertEquals("/ehr", records.path); assertEquals("list_records", records.body!!.getString("action"))
        assertEquals(patient.subject, records.body!!.getString("patientId"))
        val page = WorkspaceBindings.view(catalog.views.getValue("billingTransactions"), BindingContext(patient, null, null, null, emptyMap()), "{\"k\":1}")
        assertEquals("{\"k\":1}", page.query["startKey"])
        val admin = WorkspaceTestSupport.identity(Role.ADMIN)
        val suspend = WorkspaceBindings.action(catalog.actions.getValue("suspendPatient"),
            BindingContext(admin, null, JSONObject().put("id", "test-patient-2"), null, mapOf("adminReason" to "Synthetic reason text")))
        assertEquals("/api/v1/admin/users/patients/test-patient-2/suspend", suspend.path)
        val cancel = WorkspaceBindings.action(catalog.actions.getValue("cancelPrescription"),
            BindingContext(admin, null, JSONObject().put("prescriptionId", "test-rx"), null, emptyMap()))
        assertEquals("/prescriptions/test-rx/cancel", cancel.path); assertEquals(0, cancel.body!!.length())
        val checkIn = WorkspaceBindings.action(catalog.actions.getValue("checkIn"),
            BindingContext(patient, null, JSONObject().put("appointmentId", "test-appointment"), null, emptyMap()))
        assertEquals(true, checkIn.body!!.getBoolean("patientArrived"))
    }

    @Test fun unsafePathValuesAreRefused() {
        val admin = WorkspaceTestSupport.identity(Role.ADMIN)
        for (value in listOf("../../me", "a/b", "", "x?y=1", "%2e%2e")) {
            assertThrows(IllegalStateException::class.java) {
                WorkspaceBindings.action(catalog.actions.getValue("suspendPatient"),
                    BindingContext(admin, null, JSONObject().put("id", value), null, mapOf("adminReason" to "Synthetic reason text")))
            }
        }
    }

    @Test fun optionalValuesAreOmittedAndRequiredSessionValuesAreEnforced() {
        val staff = WorkspaceTestSupport.identity(Role.STAFF)
        val shift = WorkspaceBindings.action(catalog.actions.getValue("createShift"), BindingContext(staff, null, null, null,
            mapOf("startTime" to "2026-12-24T09:00:00Z", "endTime" to "2026-12-24T17:00:00Z", "department" to "Synthetic")))
        assertFalse(shift.body!!.has("notes")); assertEquals(staff.subject, shift.body!!.getString("staffId"))
        assertThrows(IllegalStateException::class.java) {
            WorkspaceBindings.action(catalog.actions.getValue("addClinicalNote"), BindingContext(staff, null, null, parent,
                mapOf("noteTitle" to "Synthetic", "note" to "Synthetic")))
        }
        assertThrows(IllegalStateException::class.java) {
            WorkspaceBindings.action(catalog.actions.getValue("payBill"), BindingContext(staff, null, row, null, emptyMap()))
        }
        assertNull(WorkspaceBindings.query(mapOf("state" to Binding.Input("state")), BindingContext(staff, null, null, null, emptyMap()))["state"])
    }
}
