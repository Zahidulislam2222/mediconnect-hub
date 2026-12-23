package com.mediconnect.nativeapp

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.FilterChip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
private fun Heading(text: String) = Text(text, style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })

@Composable
private fun Status(text: String, error: Boolean = false) = Text(text, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)

/** Progress indicator with a spoken label. */
@Composable
fun Loading(label: String) = CircularProgressIndicator(Modifier.semantics { contentDescription = label })

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BookingPanel(model: WorkspaceModel) {
    val content = model.workspaceContent
    val state by model.booking.state.collectAsStateWithLifecycle()
    val locale = LocalConfiguration.current.locales[0]
    val format = remember(locale) { DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(locale) }
    val dayFormat = remember(locale) { DateTimeFormatter.ofPattern("EEE d MMM", locale) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (state.step == BookingStep.CLOSED) {
            Button(onClick = model::openBooking) { Text(content.section("booking", "book")) }
            return@Column
        }
        Heading(content.section("booking", "book"))
        TextButton(onClick = { model.booking.back() }, enabled = state.step != BookingStep.WORKING) { Text(content.common("back")) }
        state.error?.let { Status(content.common(it), error = true) }
        when (state.step) {
            BookingStep.DOCTORS -> {
                Text(content.section("booking", "chooseDoctor"))
                state.doctors.forEach { doctor ->
                    Card(onClick = { model.booking.choose(doctor) }, modifier = Modifier.fillMaxWidth(), enabled = !state.busy) {
                        Column(Modifier.padding(12.dp)) {
                            Text(doctor.name, style = MaterialTheme.typography.titleSmall)
                            doctor.specialization?.let { Text(it) }
                            doctor.fee?.let { Text("${content.section("booking", "fee")}: $it") }
                        }
                    }
                }
                if (!state.busy && state.error == null && state.doctors.isEmpty()) Text(content.common("empty"))
            }
            BookingStep.SLOTS -> {
                if (state.taken) Status(content.section("booking", "slotTaken"), error = true)
                Text(content.section("booking", "chooseSlot"))
                // As on the web, times are labelled in the clinician's zone (the schedule's zone).
                val zone = state.zone ?: ZoneId.systemDefault()
                state.zone?.let { Text("${content.section("booking", "timezoneNote")} ${it.id}", color = MaterialTheme.colorScheme.onSurfaceVariant) }
                if (!state.busy && state.error == null && state.slots.isEmpty()) Text(content.section("booking", "noSlots"))
                // As on the web, a day is chosen first; every free slot of the horizon stays reachable.
                val days = state.slots.groupBy { it.atZone(zone).toLocalDate() }
                var day by remember(state.slots) { mutableStateOf(days.keys.firstOrNull()) }
                if (days.isNotEmpty()) {
                    Text(content.section("booking", "chooseDay"), style = MaterialTheme.typography.labelLarge)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        days.keys.forEach { date ->
                            FilterChip(selected = date == day, onClick = { day = date }, label = { Text(date.format(dayFormat)) })
                        }
                    }
                }
                days[day].orEmpty().forEach { slot ->
                    OutlinedButton(onClick = { model.booking.pick(slot) }, modifier = Modifier.fillMaxWidth()) {
                        Text(slot.atZone(zone).format(format))
                    }
                }
            }
            BookingStep.CONFIRM -> AlertDialog(onDismissRequest = { model.booking.back() },
                title = { Text(content.section("booking", "confirmTitle")) },
                text = { Column {
                    Text("${state.doctor?.name} · ${state.slot?.atZone(state.zone ?: ZoneId.systemDefault())?.format(format)} (${(state.zone ?: ZoneId.systemDefault()).id})")
                    Text(content.section("booking", "confirmBody"))
                } },
                confirmButton = { Button(onClick = { model.booking.confirm() }) { Text(content.common("confirm")) } },
                dismissButton = { TextButton(onClick = { model.booking.back() }) { Text(content.common("cancel")) } })
            BookingStep.WORKING -> Status(content.common("working"))
            BookingStep.BOOKED -> Status(content.section("booking", "booked"))
            BookingStep.UNCONFIRMED -> Status(content.section("booking", "unconfirmed"), error = true)
            BookingStep.FAILED -> Status(state.answer?.let { content.section("answers", it) } ?: content.section("booking", "failed"), error = true)
            BookingStep.PAYMENT_UNAVAILABLE -> Status(content.section("booking", "paymentUnavailable"), error = true)
            BookingStep.CLOSED -> Unit
        }
        if (state.busy) Loading(content.common("loading"))
    }
}

@Composable
fun MessagesPanel(model: WorkspaceModel) {
    val content = model.workspaceContent
    val state by model.messaging.state.collectAsStateWithLifecycle()
    var draft by remember(state.selected) { mutableStateOf("") }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        LaunchedEffect(state.failedSends) { state.unsent?.let { if (draft.isEmpty()) draft = it } }
        state.error?.let { Status(when (it) {
            "sendFailed", "sendInterrupted", "sendUnconfirmed" -> content.section("messaging", it)
            "suspended" -> content.section("answers", "accountSuspended")
            else -> content.common("failed")
        }, error = true) }
        val selected = state.selected
        if (selected == null) {
            Heading(content.section("messaging", "conversations"))
            if (state.loaded && state.counterparts.isEmpty()) Text(content.section("messaging", "noConversations"))
            state.counterparts.forEach { counterpart ->
                Card(onClick = { model.messaging.select(counterpart) }, modifier = Modifier.fillMaxWidth()) {
                    Text(counterpart.name, Modifier.padding(12.dp), style = MaterialTheme.typography.titleSmall)
                }
            }
        } else {
            TextButton(onClick = { model.messaging.back() }) { Text(content.common("back")) }
            Heading(selected.name)
            Text(content.section("messaging", "refreshNote"), color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (!state.busy && state.messages.isEmpty() && state.error == null) Text(content.section("messaging", "empty"))
            state.messages.forEachIndexed { index, message ->
                // The newest message is a polite live region, so arrivals are announced by screen readers.
                val announce = if (index == state.messages.lastIndex) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier
                Card(Modifier.fillMaxWidth().then(announce)) {
                    Column(Modifier.padding(12.dp)) {
                        Text(if (message.mine) content.section("messaging", "you") else selected.name, style = MaterialTheme.typography.labelLarge)
                        Text(message.text)
                    }
                }
            }
            OutlinedTextField(draft, { draft = it.take(model.catalog?.messaging?.maxMessageLength ?: 0) }, Modifier.fillMaxWidth(),
                label = { Text(content.section("messaging", "message")) }, enabled = !state.sending)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = { val text = draft; draft = ""; model.messaging.send(text) }, enabled = draft.isNotBlank() && !state.sending) {
                    Text(content.section("messaging", if (state.sending) "sending" else "send"))
                }
                TextButton(onClick = { model.messaging.refresh() }, enabled = !state.busy) { Text(content.common("refresh")) }
            }
        }
        if (state.busy) Loading(content.common("loading"))
    }
}

@Composable
fun SymptomsPanel(model: WorkspaceModel) {
    val content = model.workspaceContent
    val state by model.symptoms.state.collectAsStateWithLifecycle()
    var text by remember { mutableStateOf("") }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(content.section("symptoms", "emergency"), color = MaterialTheme.colorScheme.error)
        Text(content.section("symptoms", "intro"))
        OutlinedTextField(text, { text = it.take(model.catalog?.symptoms?.maxLength ?: 0) }, Modifier.fillMaxWidth(), enabled = !state.busy,
            label = { Text(content.section("symptoms", "describe")) }, minLines = 3)
        Button(onClick = { model.symptoms.check(text) }, enabled = text.isNotBlank() && !state.busy) { Text(content.section("symptoms", "check")) }
        if (state.busy) Loading(content.common("loading"))
        state.error?.let { Status(content.section("symptoms", it), error = true) }
        state.result?.let { result ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("${content.section("symptoms", "risk")}: ${result.risk}", style = MaterialTheme.typography.titleSmall)
                    Text("${content.section("symptoms", "reason")}: ${result.reason}")
                }
            }
        }
    }
}

@Composable
fun AssistantPanel(model: WorkspaceModel) {
    val content = model.workspaceContent
    val state by model.assistant.state.collectAsStateWithLifecycle()
    var text by remember { mutableStateOf("") }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(onClick = { model.assistant.close() }) { Text(content.common("back")) }
        Text(content.section("assistant", "title"), style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
        Text(content.section("assistant", "disclosure"))
        val patient = model.state.collectAsStateWithLifecycle().value.identity?.role == Role.PATIENT
        Text(content.section("assistant", if (patient) "human" else "humanStaff"), color = MaterialTheme.colorScheme.onSurfaceVariant)
        state.turns.forEachIndexed { index, turn ->
            val announce = if (index == state.turns.lastIndex && !turn.mine) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier
            Card(Modifier.fillMaxWidth().then(announce)) {
                Column(Modifier.padding(12.dp)) {
                    Text(content.section("assistant", if (turn.mine) "you" else "author"), style = MaterialTheme.typography.labelLarge)
                    Text(turn.text)
                }
            }
        }
        state.remaining?.let { Text("${content.section("assistant", "remaining")}: $it") }
        state.error?.let { Status(content.section("assistant", it), error = true) }
        if (state.sessionId == null) Button(onClick = { model.assistant.start() }, enabled = !state.busy) { Text(content.section("assistant", "start")) }
        else {
            OutlinedTextField(text, { text = it.take(model.catalog?.assistant?.maxLength ?: 0) }, Modifier.fillMaxWidth(),
                label = { Text(content.section("assistant", "message")) }, enabled = !state.busy)
            Button(onClick = { val value = text; text = ""; model.assistant.send(value) }, enabled = text.isNotBlank() && !state.busy) {
                Text(content.section("assistant", "send"))
            }
        }
        if (state.busy) Loading(content.common("loading"))
    }
}

@Composable
fun ScanPanel(model: WorkspaceModel, activity: ComponentActivity) {
    val content = model.workspaceContent
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(content.section("scan", "manual"))
    }
}

@Composable
fun SettingsPanel(model: WorkspaceModel, activity: ComponentActivity) {
    val content = model.workspaceContent
    val settings = model.settings?.state?.collectAsStateWithLifecycle()?.value ?: SettingsState()
    val export = model.export?.state?.collectAsStateWithLifecycle()?.value ?: ExportState()
    val avatar by model.avatar.state.collectAsStateWithLifecycle()
    val erasure by model.erasure.state.collectAsStateWithLifecycle()
    val host = activity as? MainActivity
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        model.settings?.let { editor ->
            PatientSettingsForm(settings, model.content, { editor.edit(it) }, { editor.save() }, { editor.discard() }, { editor.reload() }, { model.back() })
        }
        Heading(content.section("avatar", "title"))
        Text(content.section("avatar", "privacy"), color = MaterialTheme.colorScheme.onSurfaceVariant)
        when (avatar.step) {
            AvatarStep.UNAVAILABLE -> Text(content.section("avatar", "unavailable"))
            else -> {
                Button(onClick = { host?.pickAvatar() }, enabled = avatar.step != AvatarStep.UPLOADING && erasure.step != ErasureStep.WORKING) {
                    Text(content.section("avatar", "choose"))
                }
                when (avatar.step) {
                    AvatarStep.UPLOADING -> Status(content.section("avatar", "uploading"))
                    AvatarStep.SAVED -> Status(content.section("avatar", "saved"))
                    AvatarStep.REJECTED -> Status(content.section("avatar", "rejected"), error = true)
                    AvatarStep.FAILED -> Status(if (avatar.suspended) content.section("answers", "accountSuspended") else content.section("avatar", "failed"), error = true)
                    else -> Unit
                }
            }
        }
        // No system picker may open while an account deletion is being sent.
        if (erasure.step != ErasureStep.WORKING) PatientExportActions(export, model.content, { model.export?.download() }, { host?.selectExportDestination() })
        ErasureSection(erasure, content) { model.erasure.submit(it, content.section("erasure", "phrase")) }
    }
}

/** Typed confirmation, a second confirmation dialog, then the server's exact outcome. */
@Composable
fun ErasureSection(erasure: ErasureState, content: WorkspaceContent, submit: (String) -> Unit) {
    var typed by remember { mutableStateOf("") }
    var confirming by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Heading(content.section("erasure", "title"))
        Text(content.section("erasure", "intro"))
        val phrase = content.section("erasure", "phrase")
        when (erasure.step) {
            ErasureStep.IDLE, ErasureStep.FAILED, ErasureStep.CHANGED, ErasureStep.RETRY -> {
                OutlinedTextField(typed, { typed = it.take(phrase.length) }, Modifier.fillMaxWidth(), singleLine = true,
                    label = { Text(content.section("erasure", "phraseLabel")) }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text))
                OutlinedButton(onClick = { confirming = true }, enabled = typed == phrase) { Text(content.section("erasure", "start")) }
            }
            else -> Unit
        }
        when (erasure.step) {
            ErasureStep.WORKING -> Status(content.section("erasure", "working"))
            ErasureStep.REVIEW -> Status("${content.section("erasure", "review")} ${erasure.requestId}")
            ErasureStep.IN_PROGRESS -> Status(content.section("erasure", "inProgress"))
            ErasureStep.CHANGED -> Status(content.section("erasure", "changed"), error = true)
            ErasureStep.RETRY -> Status(content.section("erasure", "retry"), error = true)
            ErasureStep.FAILED -> Status(content.section("erasure", "failed"), error = true)
            else -> Unit
        }
        if (confirming) AlertDialog(onDismissRequest = { confirming = false },
            title = { Text(content.section("erasure", "confirmTitle")) },
            text = { Text(content.section("erasure", "confirmBody")) },
            confirmButton = { Button(onClick = { confirming = false; val value = typed; typed = ""; submit(value) }) {
                Text(content.common("confirm")) } },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(content.common("cancel")) } })
    }
}
