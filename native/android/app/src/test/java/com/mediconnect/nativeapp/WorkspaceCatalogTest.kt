package com.mediconnect.nativeapp

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.File

class WorkspaceCatalogTest {
    private val catalog = WorkspaceTestSupport.catalog()

    /** Protected web routes with the roles their RoleGuard allows (no guard = every signed-in role). */
    private fun webRoutes(): Map<String, Set<Role>> {
        val source = File("../../../src/App.tsx").readText()
        val route = Regex("""<Route path="([^"]+)" element=\{(?:<RoleGuard allowedRoles=\{\[([^\]]*)\]\}>)?""")
        val protectedStart = source.indexOf("<Route element={<ProtectedRoute />}>")
        require(protectedStart > 0)
        return route.findAll(source.substring(protectedStart)).filter { it.groupValues[1] != "*" }.associate { match ->
            val roles = match.groupValues[2].split(',').map { it.trim().trim('\'') }.filter { it.isNotEmpty() }
                .map { if (it == "practitioner") Role.DOCTOR else Role.from(it) }.toSet()
            match.groupValues[1] to roles.ifEmpty { Role.entries.toSet() }
        }
    }

    @Test fun everyProtectedWebRouteHasANativeDestinationWithTheSameRoles() {
        val routes = webRoutes()
        assertEquals(31, routes.size)
        val native = catalog.destinations.associateBy { it.route }
        val detailRoutes = setOf("/doctor/knowledge/:slug") // reader inside the knowledge destination
        // Deliberate, recorded difference: the web route has no RoleGuard, but the page lists and books the
        // caller's own patient appointments, so other roles only ever see an empty patient screen.
        // Documented narrowings of unguarded web routes: each page only works for one role on the backend
        // (own patient bookings and prescriptions; dispensing is limited to approved clinicians).
        val narrowed = mapOf("/appointments" to setOf(Role.PATIENT), "/pharmacy" to setOf(Role.PATIENT),
            "/pharmacy/scan" to setOf(Role.DOCTOR))
        for ((path, roles) in routes) {
            if (path in detailRoutes) continue
            val destination = native[path] ?: throw AssertionError("No native destination for $path")
            assertEquals("Roles for $path", narrowed[path] ?: roles, destination.roles)
        }
        assertEquals(routes.keys - detailRoutes, native.keys)
    }

    @Test fun everyDestinationViewActionInputAndFieldHasCopy() {
        val content = WorkspaceTestSupport.content()
        for (destination in catalog.destinations) {
            assertTrue(content.destination(destination.id, "title").isNotBlank())
            assertTrue(content.destination(destination.id, "summary").isNotBlank())
        }
        for (view in catalog.views.values) {
            assertTrue(content.view(view.id).isNotBlank())
            view.fields.forEach { assertTrue(content.field(it.label).isNotBlank()) }
            view.inputs.forEach { assertTrue(content.input(it.name).isNotBlank()) }
        }
        for (action in catalog.actions.values) {
            for (key in listOf("label", "confirmTitle", "confirmBody")) content.action(action.id, key)
            action.inputs.forEach { assertTrue(content.input(it.name).isNotBlank()) }
            action.result.forEach { assertTrue(content.field(it.label).isNotBlank()) }
        }
    }

    @Test fun everyAnswerHasCopyAndEveryCopyIsUsed() {
        val used = catalog.answers.values + catalog.paymentStates.values + catalog.actions.values.flatMap { it.answers.values } + BookingController.PAYMENT_UNKNOWN
        val content = WorkspaceTestSupport.content()
        used.forEach { assertTrue(it, content.section("answers", it).isNotBlank()) }
        val copy = JSONObject(WorkspaceTestSupport.resource("mobile-workspace-android-content.json")).getJSONObject("answers")
        assertEquals(emptySet<String>(), copy.keys().asSequence().toSet() - used.toSet())
    }

    @Test fun destinationsAreFilteredByRole() {
        val patient = catalog.destinationsFor(Role.PATIENT).map { it.id }
        assertTrue("patientSettings" in patient && "adminUsers" !in patient && "patientQueue" !in patient)
        val staff = catalog.destinationsFor(Role.STAFF).map { it.id }
        assertTrue("staffTasks" in staff && "patientSettings" !in staff && "adminUsers" !in staff)
        val admin = catalog.destinationsFor(Role.ADMIN).map { it.id }
        assertTrue("adminSystem" in admin && "staffTasks" !in admin)
    }

    @Test fun ownDataViewsBindTheSessionSubjectNeverInput() {
        for (view in catalog.views.values) {
            val bindings = view.query.values + view.body?.values.orEmpty()
            for ((key, binding) in view.query + view.body.orEmpty()) {
                if (key in setOf("patientId", "doctorId", "staffId", "assignedTo")) {
                    assertTrue("${view.id}.$key", binding == Binding.Subject || binding is Binding.Parent)
                }
            }
            assertTrue(bindings.none { it == Binding.PaymentMethod })
        }
    }

    private fun mutated(edit: (JSONObject) -> Unit) = WorkspaceTestSupport.catalogSource().also(edit)

    @Test fun malformedContractsAreRejected() {
        val cases = listOf<(JSONObject) -> Unit>(
            { it.getJSONObject("views").getJSONObject("patientBalance").put("service", "billing") },
            { it.getJSONObject("views").getJSONObject("patientBalance").put("path", "/billing/../admin") },
            { it.getJSONObject("views").getJSONObject("patientBalance").put("path", "https://example.test/billing") },
            { it.getJSONObject("views").getJSONObject("patientBalance").getJSONObject("query").put("patientId", "subject") },
            { it.getJSONObject("views").getJSONObject("patientBalance").put("method", "DELETE") },
            { it.getJSONObject("actions").getJSONObject("checkIn").put("method", "GET") },
            { it.getJSONObject("actions").getJSONObject("cancelSubscription").remove("inputs") },
            { it.getJSONObject("actions").getJSONObject("payBill").getJSONObject("body").remove("paymentMethodId") },
            { it.getJSONObject("actions").getJSONObject("openVitals").put("view", "missingView") },
            { it.getJSONArray("destinations").getJSONObject(0).put("roles", JSONArray().put("superuser")) },
            { it.getJSONArray("destinations").getJSONObject(1).put("route", "/patient-dashboard") },
            { it.getJSONObject("views").getJSONObject("patientAppointments").put("rowActions", JSONArray().put("missingAction")) },
            { it.getJSONObject("avatar").put("mimeTypes", JSONArray().put("image/svg+xml")) },
            { it.put("schemaVersion", 2) },
            { it.getJSONObject("views").getJSONObject("adminAuditLogList").remove("id") },
            { it.getJSONObject("actions").getJSONObject("issuePrescription").put("confirmView", "missingView") },
            { it.getJSONObject("actions").getJSONObject("issuePrescription").put("confirmView", "pickupFulfilment") },
            { it.getJSONObject("limits").put("text", 0) },
            { it.remove("limits") },
            { it.remove("answers") },
            { it.getJSONObject("actions").getJSONObject("issuePrescription").getJSONArray("inputs").getJSONObject(3).put("initial", "99") },
            { it.getJSONObject("actions").getJSONObject("issuePrescription").getJSONArray("inputs").getJSONObject(0).put("initial", "x") },
            { it.getJSONObject("answers").put("not a code", "accountClosing") },
            { it.getJSONObject("actions").getJSONObject("payBill").put("when", JSONObject().put("path", "status")) },
            { it.getJSONObject("actions").getJSONObject("payBill").getJSONArray("when").put(JSONObject().put("path", "status")) },
            { it.getJSONObject("actions").getJSONObject("cancelAppointment").getJSONObject("answers").put("200", "visitChanged") },
        )
        for (case in cases) assertThrows(Exception::class.java) { WorkspaceCatalog(mutated(case)) }
    }

    @Test fun servicesAreTheConfiguredSix() {
        assertEquals(setOf("patient", "doctor", "booking", "communication", "staff", "admin"), catalog.services)
    }
}
