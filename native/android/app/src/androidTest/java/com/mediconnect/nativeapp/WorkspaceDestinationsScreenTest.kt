package com.mediconnect.nativeapp

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

class WorkspaceDestinationsScreenTest {
    @get:Rule val compose = createComposeRule()
    private val assets = InstrumentationRegistry.getInstrumentation().targetContext.assets
    private fun read(name: String) = JSONObject(assets.open(name).bufferedReader().use { it.readText() })
    private val content = MobileContent(read("mobile-content.json"))
    private val workspace = WorkspaceContent(read("mobile-workspace-android-content.json"))
    private val catalog = WorkspaceCatalog(read("mobile-workspace-android.json"))
    private val patient = Identity("test-patient", Role.PATIENT, Instant.now().plusSeconds(600))

    private class Gateway(private val body: String) : WorkspaceGateway {
        val performed = mutableListOf<ResolvedRequest>()
        override suspend fun load(identity: Identity, request: ResolvedRequest) = body
        override suspend fun perform(identity: Identity, request: ResolvedRequest): JSONObject { performed += request; return JSONObject() }
    }

    @Test fun homeOffersOnlyTheRolesDestinations() {
        compose.setContent { MobileTheme(content) { Column(Modifier.verticalScroll(rememberScrollState())) {
            WorkspaceHome(catalog.destinationsFor(Role.STAFF), workspace, true, {})
        } } }
        compose.onNodeWithText(workspace.destination("staffTasks", "title")).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText(workspace.destination("billing", "title")).assertDoesNotExist()
        compose.onNodeWithText(workspace.destination("adminUsers", "summary")).assertDoesNotExist()
    }

    @Test fun destinationRowsRenderAndConfirmedActionRunsOnce() {
        val gateway = Gateway("{\"existingBookings\":[{\"appointmentId\":\"a1\",\"patientId\":\"test-patient\"," +
            "\"doctorName\":\"Test Clinician\",\"status\":\"CONFIRMED\",\"timeSlot\":\"2026-12-24T09:00:00Z\"}]}")
        compose.setContent {
            val scope = rememberCoroutineScope()
            val navigator = remember { WorkspaceNavigator(catalog, gateway, scope).also { it.open(patient, "Test Patient", "appointments") } }
            val state by navigator.state.collectAsState()
            MobileTheme(content) { Column(Modifier.verticalScroll(rememberScrollState())) {
                DestinationViews(state, catalog, workspace, WorkspaceFormatter(Locale.US, ZoneId.of("UTC"), catalog.currency, "Yes", "No"), navigator)
            } }
        }
        compose.onNodeWithText("Test Clinician").assertIsDisplayed()
        compose.onNodeWithText(workspace.action("cancelAppointment", "label")).performScrollTo().performClick()
        compose.onNodeWithText(workspace.action("cancelAppointment", "confirmBody")).assertIsDisplayed()
        assertTrue(gateway.performed.isEmpty())
        compose.onNodeWithText(workspace.common("confirm")).performClick()
        compose.waitUntil(5000) { gateway.performed.size == 1 }
        compose.onNodeWithText(workspace.common("done")).assertIsDisplayed()
        assertEquals("/appointments/cancel", gateway.performed.single().path)
    }

    @Test fun cancelledRowOffersNoCancelOrCheckIn() {
        val gateway = Gateway("{\"existingBookings\":[{\"appointmentId\":\"a1\",\"patientId\":\"test-patient\"," +
            "\"doctorName\":\"Test Clinician\",\"status\":\"CANCELLED\"}]}")
        compose.setContent {
            val scope = rememberCoroutineScope()
            val navigator = remember { WorkspaceNavigator(catalog, gateway, scope).also { it.open(patient, null, "appointments") } }
            val state by navigator.state.collectAsState()
            MobileTheme(content) { Column(Modifier.verticalScroll(rememberScrollState())) {
                DestinationViews(state, catalog, workspace, WorkspaceFormatter(Locale.US, ZoneId.of("UTC"), catalog.currency, "Yes", "No"), navigator)
            } }
        }
        compose.onNodeWithText("Test Clinician").assertIsDisplayed()
        compose.onNodeWithText(workspace.action("cancelAppointment", "label")).assertDoesNotExist()
        compose.onNodeWithText(workspace.action("checkIn", "label")).assertDoesNotExist()
    }

    @Test fun erasureNeedsTheTypedPhraseAndASecondConfirmation() {
        val submitted = mutableListOf<String>()
        compose.setContent { MobileTheme(content) { Column(Modifier.verticalScroll(rememberScrollState())) {
            ErasureSection(ErasureState(), workspace) { submitted += it }
        } } }
        val start = compose.onNodeWithText(workspace.section("erasure", "start"))
        start.assertIsNotEnabled()
        compose.onNodeWithText(workspace.section("erasure", "phraseLabel")).performTextInput("delete")
        start.assertIsNotEnabled()
        assertTrue(submitted.isEmpty())
    }

    @Test fun erasureOutcomesAreShownVerbatim() {
        compose.setContent { MobileTheme(content) { ErasureSection(ErasureState(ErasureStep.REVIEW, "req-123"), workspace) {} } }
        compose.onNodeWithText("${workspace.section("erasure", "review")} req-123").assertIsDisplayed()
        compose.onNodeWithText(workspace.section("erasure", "start")).assertDoesNotExist()
    }

    @Test fun erasureConfirmSubmitsOnlyAfterDialog() {
        val submitted = mutableListOf<String>()
        compose.setContent { MobileTheme(content) { ErasureSection(ErasureState(), workspace) { submitted += it } } }
        compose.onNodeWithText(workspace.section("erasure", "phraseLabel")).performTextInput(workspace.section("erasure", "phrase"))
        compose.onNodeWithText(workspace.section("erasure", "start")).assertIsEnabled().performClick()
        compose.onNodeWithText(workspace.section("erasure", "confirmBody")).assertIsDisplayed()
        assertTrue(submitted.isEmpty())
        compose.onNodeWithText(workspace.common("confirm")).performClick()
        assertEquals(listOf(workspace.section("erasure", "phrase")), submitted)
    }

    @Test fun publicPagesRenderCanonicalContent() {
        val site = PublicSite(read("public-site.json"))
        var back = 0
        compose.setContent { MobileTheme(content) { PublicPageScreen(site.pages.first { it.id == "help" }, site) { back++ } } }
        compose.onNodeWithText(site.pages.first { it.id == "help" }.title).assertIsDisplayed()
        compose.onNodeWithText(site.backLabel).performClick()
        assertEquals(1, back)
        assertEquals(listOf("about", "services", "clinicians", "help", "contact"), site.pages.map { it.id })
    }

    @Test fun searchViewWaitsForInputBeforeAnyRequest() {
        var loads = 0
        val gateway = object : WorkspaceGateway {
            override suspend fun load(identity: Identity, request: ResolvedRequest): String { loads++; return "{\"drugs\":[{\"name\":\"Synthetic drug\",\"rxcui\":\"1\"}]}" }
            override suspend fun perform(identity: Identity, request: ResolvedRequest) = JSONObject()
        }
        val doctor = Identity("test-doctor", Role.DOCTOR, Instant.now().plusSeconds(600))
        compose.setContent {
            val scope = rememberCoroutineScope()
            val navigator = remember { WorkspaceNavigator(catalog, gateway, scope).also { it.open(doctor, "Test Doctor", "clinicalTools") } }
            val state by navigator.state.collectAsState()
            MobileTheme(content) { Column(Modifier.verticalScroll(rememberScrollState())) {
                DestinationViews(state, catalog, workspace, WorkspaceFormatter(Locale.US, ZoneId.of("UTC"), catalog.currency, "Yes", "No"), navigator)
            } }
        }
        assertEquals(0, loads)
        compose.onNodeWithText(workspace.input("drugName")).performTextInput("Synthetic")
        compose.onAllNodesWithText(workspace.common("search"))[0].performClick()
        compose.waitUntil(5000) { loads == 1 }
        compose.onNodeWithText("Synthetic drug").performScrollTo().assertIsDisplayed()
    }
}
