package com.mediconnect.nativeapp

import com.amplifyframework.auth.result.AuthSignInResult
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow

interface SignInSession : SessionProvider, PasswordRecoveryService, RegistrationService {
    suspend fun signIn(email: String, password: String): AuthSignInResult
    suspend fun confirm(code: String): AuthSignInResult
    suspend fun signOut()
}

interface WorkspaceAppointments : CancellationService {
    suspend fun load(identity: Identity, cursor: String? = null): AppointmentPage
}

/** Dependencies used by the production workspace; composition remains in MobileRuntime. */
interface WorkspaceServices {
    val sessions: SignInSession
    /** Whether people can register themselves (the deployment's user pools decide). */
    val signUpOpen: Boolean
    val patientSettings: PatientSettingsService? get() = null
    val patientExport: PatientExportService? get() = null
    val catalog: WorkspaceCatalog? get() = null
    val workspace: WorkspaceGateway? get() = null
    val features: FeatureTransport? get() = null
    val avatarStorage: AvatarStorage? get() = null
    val profiles: ProfileService
    val appointments: WorkspaceAppointments
    val contract: MobileContract
    /** Subjects whose account the server reported as closing or erased (code ACCOUNT_CLOSING). */
    val accountClosing: Flow<String> get() = emptyFlow()
    var requiresExplicitSignIn: Boolean
}
