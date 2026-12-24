package com.mediconnect.nativeapp

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.amplifyframework.auth.result.AuthSignInResult
import com.amplifyframework.auth.MFAType
import com.amplifyframework.auth.result.step.AuthSignInStep
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant

data class WorkspaceState(
    val identity: Identity? = null,
    val appointments: List<Appointment> = emptyList(),
    val next: String? = null,
    val busy: Boolean = false,
    val error: String? = null,
    val challenge: Boolean = false,
    val challengeInput: ChallengeInput = ChallengeInput.CODE,
    val challengeChoices: List<MFAType> = emptyList(),
    val authenticatorSetup: AuthenticatorSetup? = null,
    val visible: Boolean = true,
    val notice: String? = null,
)

class WorkspaceModel @JvmOverloads constructor(
    application: Application,
    private val runtime: WorkspaceServices? = (application as MediConnectApplication).runtime.getOrNull(),
    injectedScope: CoroutineScope? = null,
) : AndroidViewModel(application) {
    val content = (application as MediConnectApplication).content
    val policies = (application as MediConnectApplication).policies
    private val scope = injectedScope ?: viewModelScope
    val configured = runtime != null
    val cancellation = AppointmentCancellation(runtime?.appointments, runtime?.contract?.cancellation, scope)
    val recovery = PasswordRecovery(runtime?.sessions, scope)
    val settings = runtime?.patientSettings?.let { PatientSettingsEditor(it, runtime.contract.patientSettings.maxNameLength, scope) }
    val export = runtime?.patientExport?.let { PatientExportController(it, runtime.sessions, scope) }
    val profile = ProfileEnrollment(runtime?.profiles, policies.policyVersion, scope)
    val registration = AccountRegistration(runtime?.sessions, scope)
    val workspaceContent = (application as MediConnectApplication).workspaceContent
    val catalog = runtime?.catalog
    val navigator = WorkspaceNavigator(runtime?.catalog, runtime?.workspace, scope, onSessionEnded = ::expireSession, formatter = {
        catalog?.let { WorkspaceFormatter(java.util.Locale.getDefault(), java.time.ZoneId.systemDefault(), it.currency,
            workspaceContent.common("yes"), workspaceContent.common("no")) }
    })
    val erasure = ErasureController(runtime?.features, catalog?.erasure, scope) { completeErasure() }
    val messaging = MessagingController(runtime?.features, catalog?.messaging, scope)
    val assistant = AssistantController(runtime?.features, catalog?.assistant, scope)
    val symptoms = SymptomController(runtime?.features, catalog?.symptoms, catalog?.symptomRisks ?: emptySet(), scope)
    val booking = BookingController(runtime?.features, catalog?.booking, scope, { navigator.payments }, booked = {
        val view = catalog?.destinations?.firstOrNull { it.kind == DestinationKind.BOOKING }?.views?.firstOrNull()
        view != null && navigator.confirmReload("0:$view")
    }, answers = { catalog?.answer(it) })
    val avatar = AvatarController(runtime?.avatarStorage, runtime?.features, catalog?.avatar,
        runtime?.contract?.profiles?.get(Role.PATIENT), runtime?.contract?.patientSettings?.updatePath, scope)
    /** True while a system picker (photo) is in front; the workspace is hidden but not cleared. */
    var avatarPicking = false
        private set
    private val mutable = MutableStateFlow(WorkspaceState())
    val state = mutable.asStateFlow()
    private var operation: Job? = null
    /** Sign-out started after an interrupted erasure; a new sign-in waits for it, so it cannot end the new session. */
    private var pendingSignOut: Job? = null
    private var expiry: Job? = null
    private var generation = 0L

    init {
        scope.launch {
            profile.state.collect { value ->
                val identity = mutable.value.identity
                if (value.step == ProfileStep.READY && identity != null && value.profile?.subject == identity.subject) refresh()
            }
        }
        runtime?.let { services -> scope.launch { services.accountClosing.collect(::closeAccount) } }
    }

    /** Subject whose payment was cut off by leaving the app; told once that its outcome is unknown. Memory only. */
    private var paymentInterruptedFor: String? = null

    private fun reset(visible: Boolean = true) {
        // An erasure whose DELETE may already have reached the server has an unknown outcome once cancelled:
        // the account may be gone, so the session is ended instead of being restored on return.
        val erasureInterrupted = erasure.inFlight
        if (booking.paymentInFlight || navigator.paymentInFlight) paymentInterruptedFor = mutable.value.identity?.subject
        cancellation.close(clearSession = true)
        profile.close()
        settings?.close()
        export?.close()
        closeFeatures()
        generation++
        operation?.cancel()
        expiry?.cancel()
        mutable.value = WorkspaceState(visible = visible)
        if (erasureInterrupted) {
            runtime?.requiresExplicitSignIn = true
            pendingSignOut = scope.launch { runCatching { runtime?.sessions?.signOut() } }
            mutable.value = mutable.value.copy(notice = workspaceContent.section("erasure", "interrupted"))
        }
    }

    fun hide() {
        registration.close(); recovery.close()
        val current = mutable.value
        if (SignInChallenge.retainForAuthenticator(current.challenge, current.challengeInput, current.authenticatorSetup, current.busy, current.identity != null)) {
            generation++; operation?.cancel()
            mutable.value = current.copy(visible = false)
        } else reset(visible = false)
    }

    fun openRegistration() {
        val runtime = runtime ?: return
        if (!runtime.signUpOpen) return
        runtime.requiresExplicitSignIn = true
        recovery.close(); reset(); registration.open()
    }

    fun openRecovery() {
        val runtime = runtime ?: return
        runtime.requiresExplicitSignIn = true
        registration.close()
        reset()
        recovery.open()
    }

    fun resume() {
        val retained = mutable.value.identity
        if (avatarPicking && retained != null && !retained.expired()) { mutable.value = mutable.value.copy(visible = true); return }
        if (export?.state?.value?.step == ExportStep.SELECTING && retained != null && retained.expiresAt > Instant.now()) {
            mutable.value = mutable.value.copy(visible = true); return
        }
        if (recovery.state.value.step != RecoveryStep.CLOSED || registration.state.value.step != RegistrationStep.CLOSED) return
        if (mutable.value.visible && (mutable.value.identity != null || mutable.value.busy)) return
        mutable.value = mutable.value.copy(visible = true)
        val runtime = runtime ?: return
        if (runtime.requiresExplicitSignIn) return
        runOperation("sessionExpired") { accept(runtime.sessions.fetch().identity) }
    }

    fun signIn(email: String, password: String) {
        val runtime = runtime ?: return
        if (email.isBlank() || password.isEmpty() || mutable.value.busy) return
        runtime.requiresExplicitSignIn = true
        runOperation("signInFailed") {
            pendingSignOut?.join()
            runtime.sessions.signOut()
            currentCoroutineContext().ensureActive()
            val result = runtime.sessions.signIn(email.trim(), password)
            currentCoroutineContext().ensureActive()
            if (result.nextStep.signInStep == AuthSignInStep.CONFIRM_SIGN_UP) registration.resumeConfirmation(email)
            else completeSignIn(result)
        }
    }

    fun confirm(code: String) {
        val runtime = runtime ?: return
        if (!mutable.value.challenge || code.isBlank() || mutable.value.busy) return
        val current = mutable.value
        val response = (if (current.challengeChoices.isNotEmpty()) SignInChallenge.selectionResponse(current.challengeChoices, code)
            else SignInChallenge.response(current.challengeInput, code)) ?: return
        runOperation("signInFailed") { completeSignIn(runtime.sessions.confirm(response)) }
    }

    private suspend fun completeSignIn(result: AuthSignInResult) {
        currentCoroutineContext().ensureActive()
        val runtime = runtime ?: return
        if (result.isSignedIn) {
            val identity = runtime.sessions.fetch().identity
            currentCoroutineContext().ensureActive()
            runtime.requiresExplicitSignIn = false
            accept(identity)
        } else {
            val setup = AuthenticatorSetup.fromSdk(result.nextStep)
            val input = SignInChallenge.input(result.nextStep.signInStep)?.takeUnless { it == ChallengeInput.TOTP_SETUP && setup == null }
            val choices = SignInChallenge.choices(result.nextStep)
            val supported = input != null || choices.isNotEmpty()
            mutable.value = mutable.value.copy(challenge = supported, challengeInput = input ?: ChallengeInput.CODE,
                challengeChoices = choices, authenticatorSetup = setup, error = if (supported) null else "additionalStep")
        }
    }

    private suspend fun accept(identity: Identity) {
        settings?.close()
        export?.close()
        currentCoroutineContext().ensureActive()
        val runtime = runtime ?: return
        mutable.value = WorkspaceState(identity = identity, busy = true,
            notice = if (paymentInterruptedFor == identity.subject) workspaceContent.section("answers", BookingController.PAYMENT_UNKNOWN) else null)
        if (paymentInterruptedFor == identity.subject) paymentInterruptedFor = null
        expiry?.cancel()
        expiry = scope.launch {
            delay(Duration.between(Instant.now(), identity.expiresAt).toMillis().coerceAtLeast(0))
            reset()
            mutable.value = mutable.value.copy(error = "sessionExpired")
        }
        profile.open(identity)

    }

    fun refresh(more: Boolean = false) {
        val runtime = runtime ?: return
        val current = mutable.value
        val identity = current.identity ?: return
        if (current.busy || profile.state.value.step != ProfileStep.READY || (more && current.next == null)) return
        runOperation("unavailable") {
            val page = runtime.appointments.load(identity, if (more) current.next else null)
            currentCoroutineContext().ensureActive()
            mutable.value = mutable.value.copy(
                appointments = (if (more) current.appointments + page.items else page.items).distinctBy { it.id },
                next = page.next,
            )
        }
    }

    fun openSettings() {
        val current = mutable.value
        val identity = current.identity ?: return
        if (current.visible && !current.busy && identity.role == Role.PATIENT && profile.state.value.step == ProfileStep.READY) {
            settings?.open(identity); export?.open(identity)
        }
    }

    fun closeSettings() { settings?.close(); export?.close() }

    fun pauseForExportPicker(ticket: java.util.UUID): Boolean {
        val identity = mutable.value.identity ?: return false
        if (erasure.inFlight) return false
        if (export?.state?.value != ExportState(ExportStep.SELECTING, ticket) || identity.expiresAt <= Instant.now()) return false
        closeForPicker(keepExport = true)
        return true
    }

    fun returnFromExportPicker(ticket: java.util.UUID): Boolean {
        val identity = mutable.value.identity ?: return false
        if (export?.state?.value != ExportState(ExportStep.SELECTING, ticket) || identity.expiresAt <= Instant.now()) {
            export?.cancel(ticket); return false
        }
        mutable.value = mutable.value.copy(visible = true)
        reopenSettingsAfterPicker(identity, keepExport = true)
        return true
    }

    /** The export picker was cancelled: the export ends and the settings destination reopens. */
    fun cancelExportPick(ticket: java.util.UUID) {
        export?.cancel(ticket)
        val identity = mutable.value.identity ?: return
        if (identity.expired()) return
        mutable.value = mutable.value.copy(visible = true)
        reopenSettingsAfterPicker(identity, keepExport = true)
    }

    /**
     * A system picker is in front: everything except the picker's own pending state (export ticket and bytes, or the
     * photo request) and the verified session is cleared, as for any backgrounding. Settings reopen on return.
     */
    private fun closeForPicker(keepExport: Boolean) {
        // Pickers are refused while an erasure is in flight; if one is still running, end the session as for backgrounding.
        if (erasure.inFlight) { reset(visible = false); return }
        navigator.close(); booking.close(); messaging.close(); symptoms.close(); assistant.close(); erasure.close()
        settings?.close(); cancellation.close()
        if (keepExport) avatar.close() else export?.close()
        mutable.value = mutable.value.copy(visible = false, appointments = emptyList(), next = null, notice = null)
    }

    private fun reopenSettingsAfterPicker(identity: Identity, keepExport: Boolean) {
        val destination = destinations().firstOrNull { it.kind == DestinationKind.SETTINGS } ?: return
        navigator.open(identity, profile.state.value.profile?.name, destination.id)
        settings?.open(identity); erasure.open(identity)
        if (keepExport) avatar.open(identity) else export?.open(identity)
    }

    fun openCancellation(appointment: Appointment) {
        val current = mutable.value
        val identity = current.identity ?: return
        if (current.busy || profile.state.value.step != ProfileStep.READY || current.appointments.none { it.id == appointment.id }) return
        cancellation.open(identity, appointment)
    }
    fun closeCancellation() {
        val confirmed = cancellation.state.value.step == CancellationStep.CONFIRMED
        cancellation.close()
        if (confirmed) refresh()
    }

    private fun expireSession() { reset(); mutable.value = mutable.value.copy(error = "sessionExpired") }

    /** Destinations offered to the signed-in role; patient and doctor wait for a verified own profile. */
    fun destinations(): List<Destination> {
        val identity = mutable.value.identity ?: return emptyList()
        if (identity.role in setOf(Role.PATIENT, Role.DOCTOR) && profile.state.value.step != ProfileStep.READY) return emptyList()
        return navigator.destinations(identity.role)
    }

    fun openDestination(id: String) {
        val current = mutable.value
        val identity = current.identity ?: return
        if (erasure.inFlight) return
        val destination = destinations().firstOrNull { it.id == id } ?: return
        if (!current.visible || current.busy) return
        closeFeatures()
        navigator.open(identity, profile.state.value.profile?.name, id)
        when (destination.kind) {
            DestinationKind.MESSAGES -> messaging.open(identity)
            DestinationKind.SYMPTOMS -> symptoms.open(identity)
            DestinationKind.SETTINGS -> { settings?.open(identity); export?.open(identity); avatar.open(identity); erasure.open(identity) }
            else -> Unit
        }
    }

    fun openBooking() {
        val identity = mutable.value.identity ?: return
        if (navigator.state.value.destination?.kind == DestinationKind.BOOKING) booking.open(identity)
    }

    fun openAssistant() {
        val identity = mutable.value.identity ?: return
        if (erasure.inFlight) return
        if (!mutable.value.visible || mutable.value.busy || !assistant.available) return
        closeFeatures(); assistant.open(identity)
    }

    /** Back from a destination: closes the feature controllers when the destination itself closes. */
    fun back() {
        if (erasure.inFlight) return // Back cannot cancel an account deletion that is being sent.
        if (booking.paymentInFlight || navigator.paymentInFlight) return // Nor a payment: its outcome would stay unknown.
        navigator.back()
        if (navigator.state.value.destination == null) closeFeatures()
    }

    private fun closeFeatures() {
        navigator.close(); booking.close(); messaging.close(); symptoms.close(); assistant.close(); avatar.close(); erasure.close()
        settings?.close(); export?.close()
    }

    private fun completeErasure() {
        val notice = workspaceContent.section("erasure", "erased")
        signOut()
        mutable.value = mutable.value.copy(notice = notice)
    }

    /** The server refuses changes because the account is being erased or is erased: say so and end that account's session. */
    private fun closeAccount(subject: String) {
        if (mutable.value.identity?.subject != subject) return
        val notice = workspaceContent.section("answers", "accountClosing")
        signOut()
        mutable.value = mutable.value.copy(notice = notice)
    }

    fun beginAvatarPick(): Boolean {
        val identity = mutable.value.identity ?: return false
        if (avatarPicking || erasure.inFlight || identity.expired() || avatar.state.value.step == AvatarStep.UPLOADING) return false
        avatarPicking = true; return true
    }

    /** Called when the photo picker returns; bytes are already bounded by the caller. */
    fun finishAvatarPick(bytes: ByteArray?, type: String?) {
        avatarPicking = false
        val identity = mutable.value.identity
        if (identity == null || identity.expired()) { bytes?.fill(0); return }
        mutable.value = mutable.value.copy(visible = true)
        reopenSettingsAfterPicker(identity, keepExport = false)
        if (bytes != null) avatar.upload(bytes, type)
    }

    fun pauseForAvatarPicker(): Boolean {
        val identity = mutable.value.identity ?: return false
        if (!avatarPicking || erasure.inFlight || identity.expired()) return false
        closeForPicker(keepExport = false)
        return true
    }

    fun signOut() {
        registration.close()
        recovery.close()
        val runtime = runtime ?: return
        runtime.requiresExplicitSignIn = true
        reset()
        runOperation("signInFailed") { runtime.sessions.signOut() }
    }

    private fun runOperation(error: String, block: suspend () -> Unit) {
        operation?.cancel()
        val current = ++generation
        mutable.value = mutable.value.copy(busy = true, error = null)
        operation = scope.launch {
            try { block() }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) {
                if (current == generation) {
                    val authFailed = failure is ApiFailure && failure.status == 401
                    if (authFailed) { reset(); mutable.value = mutable.value.copy(error = "sessionExpired") }
                    else mutable.value = mutable.value.copy(error = when {
                        failure is ApiFailure && failure.status == 403 -> "accessDenied"
                        mutable.value.identity != null -> "unavailable"
                        else -> error
                    })
                }
            } finally {
                if (current == generation) mutable.value = mutable.value.copy(busy = false)
            }
        }
    }
}
