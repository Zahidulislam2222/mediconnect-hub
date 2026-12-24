package com.mediconnect.nativeapp

import androidx.test.platform.app.InstrumentationRegistry
import com.amplifyframework.auth.TOTPSetupDetails
import com.amplifyframework.auth.result.AuthSignInResult
import com.amplifyframework.auth.result.step.AuthNextSignInStep
import com.amplifyframework.auth.result.step.AuthSignInStep
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.suspendCoroutine

/** Tests the real workspace model with deliberately non-cooperative provider completions. */
class WorkspaceModelLifetimeTest {
    private val application = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as MediConnectApplication
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    private val cleanups = mutableListOf<() -> Unit>()
    private val identity = Identity("test-patient", Role.PATIENT, Instant.now().plusSeconds(3600))
    private fun result(signedIn: Boolean = false, step: AuthSignInStep = AuthSignInStep.CONTINUE_SIGN_IN_WITH_TOTP_SETUP) =
        AuthSignInResult(signedIn, AuthNextSignInStep(if (signedIn) AuthSignInStep.DONE else step, emptyMap(), null,
            if (!signedIn && step == AuthSignInStep.CONTINUE_SIGN_IN_WITH_TOTP_SETUP) TOTPSetupDetails("test-key", "test-user") else null,
            null, null))

    private class Pending<T> {
        private var continuation: Continuation<T>? = null
        suspend fun await(): T = suspendCoroutine { check(continuation == null); continuation = it }
        fun complete(value: T) { val current = checkNotNull(continuation); continuation = null; current.resume(value) }
        fun fail(failure: Exception) { val current = checkNotNull(continuation); continuation = null; current.resumeWithException(failure) }
        fun close() { continuation?.let { continuation = null; it.resumeWithException(CancellationException("TEST_CLEANUP")) } }
    }
    private fun <T> pending() = Pending<T>().also { cleanups += it::close }

    private inner class Fake : WorkspaceServices, SignInSession, ProfileService, WorkspaceAppointments {
        override val sessions: SignInSession get() = this
        override val signUpOpen = true
        override val profiles: ProfileService get() = this
        override val appointments: WorkspaceAppointments get() = this
        override val contract = MobileContract(read("mobile-contract.json"), read("session-policy.json"))
        override var requiresExplicitSignIn = true
        val closing = kotlinx.coroutines.flow.MutableSharedFlow<String>(extraBufferCapacity = 1)
        override val accountClosing: kotlinx.coroutines.flow.Flow<String> get() = closing
        override val catalog = WorkspaceCatalog(read("mobile-workspace-android.json"))
        /** Feature calls wait on [featureCall] when it is set, so a request can be held in flight. */
        var featureCall: (suspend () -> NativeResponse)? = null
        var featureCalls = 0
        var signOuts = 0
        override val features = object : FeatureTransport {
            override suspend fun call(identity: Identity, service: String, path: String, query: Map<String, String>,
                                      body: JSONObject?, method: NativeHttpMethod?): NativeResponse {
                featureCalls++; return featureCall?.invoke() ?: error("UNEXPECTED_TEST_FEATURE_CALL")
            }
        }
        override val patientSettings = object : PatientSettingsService {
            override suspend fun load(identity: Identity) = settingsLoad(identity)
            override suspend fun save(identity: Identity, snapshot: PatientSettingsSnapshot, draft: PatientSettingsDraft) {}
        }
        var settingsLoad: suspend (Identity) -> PatientSettingsSnapshot = { owner ->
            PatientSettingsSnapshot(owner.subject, "Test Patient", "test@example.invalid", null, null, null)
        }
        var appointmentFailure: ApiFailure? = null
        var confirmations = 0
        var fetches = 0
        var profileLoads = 0
        var confirmation: suspend () -> AuthSignInResult = { result(true) }
        var signInResult = result()
        var session: suspend () -> SessionAccess = { SessionAccess(identity, "test-token") }
        private fun read(name: String) = JSONObject(application.assets.open(name).bufferedReader().use { it.readText() })
        override suspend fun signIn(email: String, password: String) = signInResult
        override suspend fun confirm(code: String): AuthSignInResult { confirmations++; return confirmation() }
        override suspend fun fetch(): SessionAccess { fetches++; return session() }
        override suspend fun signOut() { signOuts++ }
        override suspend fun load(identity: Identity): OwnProfile { profileLoads++; return OwnProfile(identity.subject, "Test Patient", "test@example.invalid") }
        override suspend fun create(identity: Identity, details: ProfileDetails, policyVersion: String) = error("UNEXPECTED_TEST_CREATE")
        override suspend fun load(identity: Identity, cursor: String?): AppointmentPage {
            appointmentFailure?.let { throw it }
            return AppointmentPage(emptyList(), null)
        }
        override suspend fun find(identity: Identity, appointmentId: String): Appointment = error("UNEXPECTED_TEST_FIND")
        override suspend fun cancel(identity: Identity, appointmentId: String) = error("UNEXPECTED_TEST_CANCEL")
        override suspend fun requestReset(username: String): Boolean = error("UNEXPECTED_TEST_RESET")
        override suspend fun confirmReset(username: String, password: String, code: String) = error("UNEXPECTED_TEST_RESET")
        override suspend fun register(username: String, password: String, name: String): Boolean = error("UNEXPECTED_TEST_REGISTRATION")
        override suspend fun confirmRegistration(username: String, code: String): Boolean = error("UNEXPECTED_TEST_REGISTRATION")
        override suspend fun resendRegistration(username: String) = error("UNEXPECTED_TEST_REGISTRATION")
    }
    private fun model(fake: Fake) = WorkspaceModel(application, fake, scope).also {
        it.signIn("test@example.invalid", "test-password")
        assertTrue(it.state.value.challenge)
        assertFalse(it.state.value.busy)
    }
    @After fun close() { scope.cancel(); cleanups.forEach { it() } }

    @Test fun idleAuthenticatorSurvivesBackgroundWithoutAuthenticating() {
        val fake = Fake(); val model = model(fake)
        model.hide(); assertFalse(model.state.value.visible)
        model.resume()
        assertTrue(model.state.value.visible); assertTrue(model.state.value.challenge)
        assertNotNull(model.state.value.authenticatorSetup); assertNull(model.state.value.identity)
        assertEquals(0, fake.confirmations); assertEquals(0, fake.fetches); assertEquals(0, fake.profileLoads)
        assertTrue(fake.requiresExplicitSignIn)
    }
    @Test fun lateSignedInConfirmationAfterBackgroundCannotRestoreSession() {
        val held = pending<AuthSignInResult>(); val fake = Fake().apply { confirmation = { held.await() } }; val model = model(fake)
        model.confirm("123456"); model.hide(); held.complete(result(true))
        assertEquals(WorkspaceState(visible = false), model.state.value)
        assertEquals(0, fake.fetches); assertEquals(0, fake.profileLoads); assertTrue(fake.requiresExplicitSignIn)
    }
    @Test fun lateChallengeAfterBackgroundCannotRestoreSetup() {
        val held = pending<AuthSignInResult>(); val fake = Fake().apply { confirmation = { held.await() } }; val model = model(fake)
        model.confirm("123456"); model.hide(); held.complete(result())
        assertEquals(WorkspaceState(visible = false), model.state.value)
        assertEquals(0, fake.fetches); assertEquals(0, fake.profileLoads)
    }
    @Test fun lateConfirmationAfterExplicitSignOutCannotClearLatch() {
        val held = pending<AuthSignInResult>(); val fake = Fake().apply { confirmation = { held.await() } }; val model = model(fake)
        model.confirm("123456"); model.signOut(); held.complete(result(true))
        assertEquals(WorkspaceState(), model.state.value); assertTrue(fake.requiresExplicitSignIn)
        assertEquals(0, fake.fetches); assertEquals(0, fake.profileLoads)
    }
    @Test fun lateSessionFetchAfterBackgroundCannotLoadProfile() {
        val held = pending<SessionAccess>(); val fake = Fake().apply { session = { held.await() } }; val model = model(fake)
        model.confirm("123456"); assertEquals(1, fake.fetches)
        model.hide(); held.complete(SessionAccess(identity, "test-token"))
        assertEquals(WorkspaceState(visible = false), model.state.value)
        assertEquals(0, fake.profileLoads); assertTrue(fake.requiresExplicitSignIn)
    }
    @Test fun cancelledOldSuccessCannotOverwriteNewChallenge() {
        val held = pending<AuthSignInResult>(); val fake = Fake().apply { confirmation = { held.await() } }; val model = model(fake)
        model.confirm("123456"); model.signOut()
        fake.signInResult = result(step = AuthSignInStep.CONFIRM_SIGN_IN_WITH_SMS_MFA_CODE)
        model.signIn("test@example.invalid", "test-password")
        val newer = model.state.value; held.complete(result())
        assertEquals(newer, model.state.value); assertNull(model.state.value.authenticatorSetup)
        assertEquals(0, fake.fetches); assertTrue(fake.requiresExplicitSignIn)
    }
    @Test fun cancelledOldErrorCannotOverwriteNewBusyAttempt() {
        val old = pending<AuthSignInResult>(); val newer = pending<AuthSignInResult>()
        val fake = Fake().apply { confirmation = { old.await() } }; val model = model(fake)
        model.confirm("123456"); model.signOut(); model.signIn("test@example.invalid", "test-password")
        fake.confirmation = { newer.await() }; model.confirm("654321")
        val current = model.state.value; old.fail(IllegalStateException("TEST_OLD_FAILURE"))
        assertEquals(current, model.state.value); assertTrue(model.state.value.busy)
        newer.complete(result(true)); assertEquals(identity, model.state.value.identity)
    }
    @Test fun duplicateConfirmationMakesOneCallAndSuccessRequiresFreshSession() {
        val held = pending<AuthSignInResult>(); val fake = Fake().apply { confirmation = { held.await() } }; val model = model(fake)
        model.confirm("123456"); model.confirm("654321")
        assertEquals(1, fake.confirmations); assertEquals(0, fake.fetches); assertNull(model.state.value.identity)
        held.complete(result(true))
        assertEquals(1, fake.fetches); assertEquals(1, fake.profileLoads)
        assertEquals(identity, model.state.value.identity); assertFalse(fake.requiresExplicitSignIn)
    }
    @Test fun rejectedConfirmationCanRetryWithoutFalseAuthentication() {
        val fake = Fake().apply { confirmation = { error("TEST_REJECTED_CODE") } }; val model = model(fake)
        model.confirm("123456")
        assertTrue(model.state.value.challenge); assertFalse(model.state.value.busy); assertNull(model.state.value.identity)
        assertEquals(0, fake.fetches); assertTrue(fake.requiresExplicitSignIn)
        fake.confirmation = { result(true) }; model.confirm("654321")
        assertEquals(identity, model.state.value.identity); assertEquals(2, fake.confirmations)
    }
    private fun settingsModel(fake: Fake): WorkspaceModel = model(fake).also {
        it.confirm("123456")
        assertEquals(ProfileStep.READY, it.profile.state.value.step)
        it.openSettings()
        assertEquals(SettingsStep.EDITING, it.settings!!.state.value.step)
    }
    @Test fun settingsPrivateDraftClearsOnBackgroundAndSignOut() {
        val fake = Fake(); val model = settingsModel(fake)
        val editor = model.settings!!
        editor.edit(editor.state.value.draft!!.copy(address = "Test private draft"))
        model.hide()
        assertEquals(SettingsState(), editor.state.value)
        model.resume(); model.openSettings()
        assertEquals(SettingsStep.EDITING, editor.state.value.step)
        assertNull(editor.state.value.draft!!.address)
        model.signOut()
        assertEquals(SettingsState(), editor.state.value)
        assertNull(model.state.value.identity)
    }
    @Test fun photoPickerKeepsOnlyThePickerAndReopensSettings() {
        val fake = Fake(); val model = settingsModel(fake)
        model.openDestination("patientSettings")
        assertEquals("patientSettings", model.navigator.state.value.destination?.id)
        assertEquals(SettingsStep.EDITING, model.settings!!.state.value.step)
        assertTrue(model.beginAvatarPick()); assertTrue(model.pauseForAvatarPicker())
        // While the picker is in front only the verified session and the photo request remain.
        assertFalse(model.state.value.visible)
        assertNull(model.navigator.state.value.destination)
        assertEquals(SettingsState(), model.settings!!.state.value)
        assertTrue(model.state.value.appointments.isEmpty())
        assertEquals(identity, model.state.value.identity)
        model.resume()
        model.finishAvatarPick(null, null)
        assertTrue(model.state.value.visible)
        assertEquals("patientSettings", model.navigator.state.value.destination?.id)
        assertEquals(SettingsStep.EDITING, model.settings!!.state.value.step)
        assertEquals(1, fake.fetches) // no new sign-in round trip
    }
    @Test fun erasureInFlightBlocksBackAndBackgroundingEndsTheSession() {
        val held = pending<NativeResponse>()
        val fake = Fake().apply { featureCall = { held.await() } }; val model = settingsModel(fake)
        model.openDestination("patientSettings")
        val phrase = model.workspaceContent.section("erasure", "phrase")
        model.erasure.submit(phrase, phrase)
        assertEquals(ErasureStep.WORKING, model.erasure.state.value.step); assertEquals(1, fake.featureCalls)
        model.back(); model.openAssistant(); model.openDestination("patientDashboard")
        assertEquals("patientSettings", model.navigator.state.value.destination?.id)
        // No system picker may open (and silently cancel the DELETE) while the outcome is pending.
        assertFalse(model.beginAvatarPick()); assertFalse(model.pauseForAvatarPicker())
        assertEquals(ErasureStep.WORKING, model.erasure.state.value.step)
        val before = fake.signOuts
        model.hide()
        // The outcome is unknown: the session ends and is not restored on return.
        assertNull(model.state.value.identity)
        assertEquals(model.workspaceContent.section("erasure", "interrupted"), model.state.value.notice)
        assertTrue(fake.requiresExplicitSignIn); assertEquals(before + 1, fake.signOuts)
        val fetches = fake.fetches
        model.resume()
        assertEquals(fetches, fake.fetches); assertNull(model.state.value.identity)
        assertEquals(1, fake.featureCalls) // never retried
    }
    @Test fun pickerPauseIsRefusedWithoutAPendingPick() {
        val fake = Fake(); val model = settingsModel(fake)
        model.openDestination("patientSettings")
        assertFalse(model.pauseForAvatarPicker())
        model.hide()
        assertNull(model.state.value.identity); assertNull(model.navigator.state.value.destination)
    }
    @Test fun workspaceUnauthorizedRefreshClearsSettingsAndIdentity() {
        val fake = Fake(); val model = settingsModel(fake)
        fake.appointmentFailure = ApiFailure(401)
        model.refresh()
        assertEquals(SettingsState(), model.settings!!.state.value)
        assertNull(model.state.value.identity)
        assertEquals("sessionExpired", model.state.value.error)
    }
    @Test fun aBookingPaymentCannotBeLeftSilently() {
        val held = pending<NativeResponse>()
        val week = JSONObject().apply { for (day in listOf("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")) put(day, "09:00-17:00") }
        val replies = ArrayDeque(listOf(JSONObject().put("doctors", org.json.JSONArray().put(JSONObject().put("doctorId", "d1").put("name", "Test Doctor"))),
            JSONObject().put("timezone", "UTC").put("schedule", week), JSONObject().put("existingBookings", org.json.JSONArray())))
        val fake = Fake().apply { featureCall = { replies.removeFirstOrNull()?.let { NativeResponse(it.toString().toByteArray(), 200, null) } ?: held.await() } }
        val model = settingsModel(fake)
        model.navigator.payments = PaymentMethodSource { "pm_test_synthetic" }
        model.openDestination("appointments"); model.booking.open(identity)
        model.booking.choose(model.booking.state.value.doctors.single()); model.booking.pick(model.booking.state.value.slots.first())
        model.booking.confirm()
        assertTrue(model.booking.paymentInFlight); assertEquals(4, fake.featureCalls)
        model.back()
        assertTrue("Back does not cancel a payment that is being sent", model.booking.paymentInFlight)
        model.hide()
        assertEquals(BookingState(), model.booking.state.value)
        model.resume()
        assertEquals(identity.subject, model.state.value.identity?.subject)
        assertEquals(model.workspaceContent.section("answers", BookingController.PAYMENT_UNKNOWN), model.state.value.notice)
        assertEquals("never sent again", 4, fake.featureCalls)
    }
    @Test fun aClosingAccountIsToldAndSignedOutButAnotherSubjectIsNot() {
        val fake = Fake(); val model = settingsModel(fake)
        fake.closing.tryEmit("another-subject")
        assertEquals(identity.subject, model.state.value.identity?.subject)
        val before = fake.signOuts
        fake.closing.tryEmit(identity.subject)
        assertNull(model.state.value.identity); assertEquals(before + 1, fake.signOuts)
        assertEquals(model.workspaceContent.section("answers", "accountClosing"), model.state.value.notice)
        assertEquals(SettingsState(), model.settings!!.state.value); assertTrue(fake.requiresExplicitSignIn)
    }
    @Test fun lateSettingsLoadCannotRestorePrivateDataAfterBackground() {
        val fake = Fake(); val model = settingsModel(fake)
        model.settings!!.close()
        val held = pending<PatientSettingsSnapshot>()
        fake.settingsLoad = { held.await() }
        model.openSettings()
        assertEquals(SettingsStep.LOADING, model.settings!!.state.value.step)
        model.hide()
        held.complete(PatientSettingsSnapshot(identity.subject, "Test Patient", "test@example.invalid", null, null, null))
        assertEquals(SettingsState(), model.settings!!.state.value)
        assertNull(model.state.value.identity)
    }

}
