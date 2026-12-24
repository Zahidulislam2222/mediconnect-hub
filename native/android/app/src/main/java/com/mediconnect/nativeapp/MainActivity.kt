package com.mediconnect.nativeapp

import android.os.Bundle
import androidx.activity.result.contract.ActivityResultContracts
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import com.amplifyframework.auth.cognito.challengeResponse

class MainActivity : ComponentActivity() {
    private val model: WorkspaceModel by viewModels()
    private val exportRequest = ExportPickerRequest()
    private val exportDestination = registerForActivityResult(ActivityResultContracts.CreateDocument(PatientExportDocument.mimeType)) { uri ->
        val ticket = exportRequest.finish()
        // After process death there is no ticket, but the picker may still have created an empty document.
        if (ticket == null && uri != null) lifecycleScope.launch { PatientExportDocument.discard(contentResolver, uri) }
        if (ticket != null) {
            if (uri == null) model.cancelExportPick(ticket)
            else if (model.returnFromExportPicker(ticket)) {
                model.export?.save(ticket, write = { bytes, valid -> PatientExportDocument.write(contentResolver, uri, bytes, valid) },
                    discard = { PatientExportDocument.discard(contentResolver, uri) })
            } else lifecycleScope.launch { PatientExportDocument.discard(contentResolver, uri) }
        }
    }
    private val avatarPicker = registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        lifecycleScope.launch {
            val bytes = uri?.let { withContext(Dispatchers.IO) { readBounded(it, (model.catalog?.avatar?.maxBytes ?: 0) + 1) } }
            model.finishAvatarPick(bytes, uri?.let { contentResolver.getType(it) })
        }
    }
    /** Reads at most [limit] bytes; a larger file is returned truncated and then rejected by size. */
    private fun readBounded(uri: android.net.Uri, limit: Int): ByteArray? = try {
        contentResolver.openInputStream(uri)?.use { input ->
            val out = java.io.ByteArrayOutputStream(); val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            while (out.size() < limit) { val read = input.read(buffer, 0, minOf(buffer.size, limit - out.size())); if (read < 0) break; out.write(buffer, 0, read) }
            out.toByteArray()
        }
    } catch (_: Exception) { null }
    fun pickAvatar() {
        if (!model.beginAvatarPick()) return
        try { avatarPicker.launch(androidx.activity.result.PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
        catch (_: Exception) { model.finishAvatarPick(null, null) }
    }
    fun selectExportDestination() {
        if (model.erasure.inFlight) return
        val ticket = exportRequest.begin { model.export?.selectDestination() } ?: return
        try { exportDestination.launch(model.content.label("export", "filenamePrefix") + PatientExportDocument.extension) }
        catch (_: Exception) { exportRequest.finish(); model.export?.cancel(ticket) }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // A configuration change keeps the ViewModel, so a pending picker keeps its ticket; after process death the
        // model is new and nothing is pending. Any other retained ticket is cancelled.
        val retained = model.export?.state?.value?.takeIf { it.step == ExportStep.SELECTING }?.ticket
        exportRequest.restorePending(savedInstanceState?.getBoolean(ExportPickerRequest.savedStateKey) == true, retained)
        if (savedInstanceState != null && exportRequest.ticket == null)
            model.export?.state?.value?.takeIf { it.step == ExportStep.SELECTING }?.ticket?.let { model.export?.cancel(it) }
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        enableEdgeToEdge()
        setContent {
            var welcome by remember { mutableStateOf(true) }
            val journey = (application as MediConnectApplication).journey
            val state by model.state.collectAsStateWithLifecycle()
            val cancellation by model.cancellation.state.collectAsStateWithLifecycle()
            val recovery by model.recovery.state.collectAsStateWithLifecycle()
            val profile by model.profile.state.collectAsStateWithLifecycle()
            val registration by model.registration.state.collectAsStateWithLifecycle()
            val settings = model.settings?.state?.collectAsStateWithLifecycle()?.value ?: SettingsState()
            val export = model.export?.state?.collectAsStateWithLifecycle()?.value ?: ExportState()
            val workspace by model.navigator.state.collectAsStateWithLifecycle()
            val assistant by model.assistant.state.collectAsStateWithLifecycle()
            MobileTheme(model.content) {
                val canReturnHome = state.identity == null && !state.busy && !state.challenge &&
                    recovery.step == RecoveryStep.CLOSED && registration.step == RegistrationStep.CLOSED
                BackHandler(enabled = !welcome && canReturnHome) { welcome = true }
                BackHandler(enabled = workspace.destination != null) { model.back() }
                BackHandler(enabled = assistant.open) { model.assistant.close() }
                workspace.link?.let { link -> LaunchedEffect(link) { model.navigator.consumeLink(); openExternal(link) } }
                if (welcome && state.identity == null && !state.challenge) {
                    JourneyWelcome(journey, (application as MediConnectApplication).publicSite) { welcome = false }
                } else if (state.identity != null && workspace.destination?.kind == DestinationKind.LIBRARY && state.visible) {
                    JourneyLibrary(journey, EditorialKind.KNOWLEDGE) { model.back() }
                } else {
                WorkspaceScreen(state, model.content, model.configured, BuildConfig.RESIDENCY,
                    model::signIn, model::confirm, model::signOut, model::refresh,
                    recovery, model::openRecovery, model.recovery::request, model.recovery::confirm, model.recovery::close,
                    model.policies, registration, model::openRegistration, model.registration::accept, model.registration::register,
                    model.registration::confirm, model.registration::resend, model.registration::close,
                    profile, model.profile::accept, model.profile::submit, model.profile::check,
                    cancellation, model::openCancellation, model.cancellation::confirm, model.cancellation::check, model::closeCancellation,
                    settings = settings, openSettings = model::openSettings,
                    editSettings = { model.settings?.edit(it) }, saveSettings = { model.settings?.save() },
                    discardSettings = { model.settings?.discard() }, reloadSettings = { model.settings?.reload() },
                    closeSettings = model::closeSettings, settingsAvailable = model.settings != null,
                    export = export, prepareExport = { model.export?.download() }, saveExport = ::selectExportDestination,
                    homeLabel = journey.home, returnHome = if (canReturnHome) ({ welcome = true }) else null,
                    workspaceHome = model.destinations().takeIf { it.isNotEmpty() }?.let { destinations ->
                        { WorkspaceHome(destinations, model.workspaceContent, !state.busy, model::openDestination,
                            if (model.assistant.available) model::openAssistant else null) }
                    },
                    destinationScreen = when {
                        state.identity == null -> null
                        assistant.open -> ({ AssistantPanel(model) })
                        workspace.destination != null -> ({ DestinationScreen(workspace, model, this@MainActivity) })
                        else -> null
                    }, signUpOpen = (application as MediConnectApplication).runtime.getOrNull()?.signUpOpen == true)
                }
            }
        }
    }
    override fun onStart() { super.onStart(); model.resume() }
    private fun openExternal(link: String) {
        val safe = SafeLinks.https(link) ?: return
        try { startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(safe))) }
        catch (_: android.content.ActivityNotFoundException) { }
    }
    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean(ExportPickerRequest.savedStateKey, exportRequest.pending)
        super.onSaveInstanceState(outState)
    }
    override fun onStop() {
        // A configuration change (rotation) keeps the same process and ViewModel; nothing is backgrounded.
        if (isChangingConfigurations) { super.onStop(); return }
        val ticket = exportRequest.ticket
        if ((ticket == null || !model.pauseForExportPicker(ticket)) && !model.pauseForAvatarPicker()) model.hide()
        super.onStop()
    }
}

@Composable
fun MobileTheme(content: MobileContent, children: @Composable () -> Unit) {
    fun color(key: String) = Color(android.graphics.Color.parseColor(content.label("theme", key)))
    MaterialTheme(colorScheme = lightColorScheme(
        primary = color("accent"), onPrimary = color("onAccent"), background = color("background"),
        onBackground = color("foreground"), surface = color("surface"), onSurface = color("foreground"),
        onSurfaceVariant = color("muted"), error = color("error"),
    ), content = children)
}

@Composable
fun WorkspaceScreen(state: WorkspaceState, content: MobileContent, configured: Boolean, residency: String,
                    signIn: (String, String) -> Unit, confirm: (String) -> Unit,
                    signOut: () -> Unit, refresh: (Boolean) -> Unit,
                    recovery: RecoveryState, openRecovery: () -> Unit, requestReset: (String) -> Unit,
                    confirmReset: (String, String) -> Unit, closeRecovery: () -> Unit,
                    policies: MobilePolicies, registration: RegistrationState, openRegistration: () -> Unit,
                    acceptTerms: (Boolean) -> Unit, register: (String, String, String) -> Unit,
                    confirmRegistration: (String) -> Unit, resendRegistration: () -> Unit, closeRegistration: () -> Unit,
                    profile: ProfileState = ProfileState(), acceptProfile: (Boolean) -> Unit = {},
                    saveProfile: (String, String, String) -> Unit = { _, _, _ -> }, checkProfile: () -> Unit = {},
                    cancellation: CancellationState = CancellationState(), openCancellation: (Appointment) -> Unit = {},
                    confirmCancellation: () -> Unit = {}, checkCancellation: () -> Unit = {}, closeCancellation: () -> Unit = {},
                    settings: SettingsState = SettingsState(), settingsAvailable: Boolean = false,
                    openSettings: () -> Unit = {}, editSettings: (PatientSettingsDraft) -> Unit = {},
                    saveSettings: () -> Unit = {}, discardSettings: () -> Unit = {}, reloadSettings: () -> Unit = {}, closeSettings: () -> Unit = {},
                    export: ExportState = ExportState(), prepareExport: () -> Unit = {}, saveExport: () -> Unit = {},
                    homeLabel: String = "", returnHome: (() -> Unit)? = null,
                    workspaceHome: (@Composable () -> Unit)? = null, destinationScreen: (@Composable () -> Unit)? = null,
                    signUpOpen: Boolean = true) {
    CancellationDialog(cancellation, content, confirmCancellation, checkCancellation, closeCancellation)
    Scaffold { padding ->
        LazyColumn(Modifier.fillMaxSize().padding(padding).imePadding(), contentPadding = PaddingValues(24.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(content.text("brand"), style = MaterialTheme.typography.headlineLarge)
                    Text(content.text("tagline"), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(content.label("residency", residency), style = MaterialTheme.typography.labelLarge)
                }
            }
            if (!state.visible) return@LazyColumn
            if (returnHome != null) item { TextButton(onClick = returnHome) { Text(homeLabel) } }
            item { PolicyLinks(policies, content) }
            if (!configured) {
                item { Text(content.text("configurationUnavailable")) }
                return@LazyColumn
            }
            if (registration.step != RegistrationStep.CLOSED) {
                item { RegistrationForm(registration, content, policies, acceptTerms, register, confirmRegistration, resendRegistration, closeRegistration) }
                return@LazyColumn
            }
            if (recovery.step != RecoveryStep.CLOSED) {
                item { RecoveryForm(recovery, content, requestReset, confirmReset, closeRecovery) }
                return@LazyColumn
            }
            state.error?.let { key -> item { Text(content.text(key), color = MaterialTheme.colorScheme.error) } }
            state.notice?.let { notice -> item { Text(notice) } }
            if (state.identity == null) {
                item { SignInForm(state, content, signIn, confirm, signOut, openRecovery, openRegistration, signUpOpen) }
            } else {
                item {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(content.label("roles", state.identity.role.key), style = MaterialTheme.typography.titleLarge)
                        TextButton(onClick = signOut) { Text(content.text("signOut")) }
                    }
                }
                if (destinationScreen != null) {
                    item { destinationScreen() }
                    return@LazyColumn
                }
                if (state.identity.role == Role.PATIENT || state.identity.role == Role.DOCTOR) {
                    if (profile.step != ProfileStep.READY && profile.step != ProfileStep.CLOSED) {
                        item { ProfileSetup(profile, state.identity.role, content, policies, acceptProfile, saveProfile, checkProfile) }
                        return@LazyColumn
                    }
                    if (state.identity.role == Role.PATIENT && settingsAvailable && profile.step == ProfileStep.READY) {
                        if (settings.step != SettingsStep.CLOSED) {
                            item { PatientSettingsForm(settings, content, editSettings, saveSettings, discardSettings, reloadSettings, closeSettings) }
                            item { PatientExportActions(export, content, prepareExport, saveExport) }
                            return@LazyColumn
                        }
                        item { TextButton(onClick = openSettings, enabled = !state.busy) { Text(content.label("settings", "open")) } }
                    }
                    if (profile.step == ProfileStep.READY) workspaceHome?.let { home -> item { home() } }
                    item {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(content.text("appointments"), style = MaterialTheme.typography.headlineSmall)
                            TextButton(onClick = { refresh(false) }, enabled = !state.busy) { Text(content.text("refresh")) }
                        }
                    }
                    if (!state.busy && state.error == null && state.appointments.isEmpty()) {
                        item { Text(content.text("emptyAppointments")) }
                    }
                    items(state.appointments, key = { it.id }) { appointment ->
                        Column {
                            AppointmentCard(appointment, content)
                            if (state.identity.role == Role.PATIENT) TextButton(onClick = { openCancellation(appointment) }, enabled = !state.busy) {
                                Text(content.text("cancelAppointment"))
                            }
                        }
                    }
                    if (state.next != null) item {
                        Button(onClick = { refresh(true) }, enabled = !state.busy) { Text(content.text("loadMore")) }
                    }
                } else if (workspaceHome != null) item { workspaceHome() } else item { Text(content.text("roleUnavailable")) }
            }
            if (state.busy) item { CircularProgressIndicator() }
        }
    }
}

@Composable
private fun SignInForm(state: WorkspaceState, content: MobileContent,
                       signIn: (String, String) -> Unit, confirm: (String) -> Unit, cancel: () -> Unit, openRecovery: () -> Unit, openRegistration: () -> Unit, signUpOpen: Boolean) {
    // Deliberately remember, not rememberSaveable: credentials must never enter saved instance state.
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var code by remember(state.challenge, state.challengeInput, state.challengeChoices) { mutableStateOf("") }
    var revealSetup by remember(state.challengeInput, state.authenticatorSetup) { mutableStateOf(false) }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
        email = ""; password = ""; code = ""; revealSetup = false
    }
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        if (state.challenge && state.challengeChoices.isNotEmpty()) {
            Text(content.text("chooseMfa"), style = MaterialTheme.typography.titleMedium)
            state.challengeChoices.forEach { choice ->
                Button(onClick = { confirm(choice.challengeResponse) }, enabled = !state.busy) {
                    Text(content.text(SignInChallenge.label(choice)))
                }
            }
            TextButton(onClick = cancel) { Text(content.text("cancel")) }
        } else if (state.challenge) {
            if (state.challengeInput == ChallengeInput.TOTP_SETUP) {
                Text(content.text("authenticatorSetupInstructions"))
                state.authenticatorSetup?.let { setup ->
                    TextButton(onClick = { revealSetup = !revealSetup }, enabled = !state.busy) {
                        Text(content.text(if (revealSetup) "hideSetupKey" else "revealSetupKey"))
                    }
                    if (revealSetup) Text(setup.displayKey(), fontFamily = FontFamily.Monospace)
                }
            }
            if (state.challengeInput == ChallengeInput.EMAIL) Text(content.text("mfaEmailSetupInstructions"))
            OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth(), enabled = !state.busy,
                label = { Text(content.text(when (state.challengeInput) {
                    ChallengeInput.CODE -> "code"; ChallengeInput.PASSWORD -> "password"; ChallengeInput.NEW_PASSWORD -> "newPassword"
                    ChallengeInput.EMAIL -> "mfaEmailAddress"
                    ChallengeInput.TOTP_SETUP -> "code"
                })) }, singleLine = true,
                visualTransformation = if (state.challengeInput == ChallengeInput.EMAIL) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = when (state.challengeInput) {
                    ChallengeInput.CODE, ChallengeInput.TOTP_SETUP -> KeyboardType.NumberPassword
                    ChallengeInput.EMAIL -> KeyboardType.Email
                    else -> KeyboardType.Password
                }))
            Button(onClick = { val value = code; code = ""; revealSetup = false; confirm(value) },
                enabled = !state.busy && code.isNotBlank() && (state.challengeInput != ChallengeInput.TOTP_SETUP || state.authenticatorSetup != null)) { Text(content.text("verify")) }
            TextButton(onClick = { code = ""; revealSetup = false; cancel() }) { Text(content.text("cancel")) }
        } else {
            OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth(), enabled = !state.busy,
                label = { Text(content.text("email")) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
            OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), enabled = !state.busy,
                label = { Text(content.text("password")) }, singleLine = true, visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
            Button(onClick = { val value = password; password = ""; signIn(email, value) },
                enabled = !state.busy && email.isNotBlank() && password.isNotEmpty()) { Text(content.text("signIn")) }
            if (signUpOpen) TextButton(onClick = { email = ""; password = ""; code = ""; openRegistration() }, enabled = !state.busy) {
                Text(content.text("createAccount"))
            } else Text(content.text("signUpByInvitation"))
            TextButton(onClick = { email = ""; password = ""; code = ""; openRecovery() }, enabled = !state.busy) {
                Text(content.text("forgotPassword"))
            }
        }
    }
}

@Composable
fun RecoveryForm(state: RecoveryState, content: MobileContent, request: (String) -> Unit,
                 confirm: (String, String) -> Unit, close: () -> Unit) {
    var email by remember(state.step) { mutableStateOf("") }
    var password by remember(state.step) { mutableStateOf("") }
    var code by remember(state.step) { mutableStateOf("") }
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Text(content.text("recoveryTitle"), style = MaterialTheme.typography.headlineSmall)
        if (state.failed) Text(content.text("recoveryFailed"), color = MaterialTheme.colorScheme.error)
        when (state.step) {
            RecoveryStep.REQUEST -> {
                OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth(), enabled = !state.busy,
                    label = { Text(content.text("email")) }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                Button(onClick = { val value = email; email = ""; request(value) }, enabled = !state.busy && email.isNotBlank()) {
                    Text(content.text("sendResetCode"))
                }
            }
            RecoveryStep.CONFIRM -> {
                Text(content.text("recoveryInstructions"))
                OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth(), enabled = !state.busy,
                    label = { Text(content.text("code")) }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword))
                OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), enabled = !state.busy,
                    label = { Text(content.text("newPassword")) }, singleLine = true, visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                Button(onClick = { val secret = password; val value = code; password = ""; code = ""; confirm(secret, value) },
                    enabled = !state.busy && code.isNotBlank() && password.isNotEmpty()) { Text(content.text("resetPassword")) }
            }
            RecoveryStep.COMPLETE -> Text(content.text("recoveryComplete"))
            RecoveryStep.CLOSED -> Unit
        }
        if (state.busy) CircularProgressIndicator()
        TextButton(onClick = { email = ""; password = ""; code = ""; close() }) { Text(content.text("backToSignIn")) }
    }
}

@Composable
private fun AppointmentCard(appointment: Appointment, content: MobileContent) {
    val time = appointment.time?.atZone(ZoneId.systemDefault())?.format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM))
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(appointment.person ?: content.text("unknown"), style = MaterialTheme.typography.titleMedium)
            Text(time ?: content.text("unknown"))
            Text(appointment.status ?: content.text("unknown"), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
