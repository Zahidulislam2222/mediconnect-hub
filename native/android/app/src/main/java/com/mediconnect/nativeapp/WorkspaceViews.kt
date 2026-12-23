package com.mediconnect.nativeapp

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import org.json.JSONObject

/** Copy for the role destinations, from `native/shared/mobile-workspace-android-content.json`. */
class WorkspaceContent(private val source: JSONObject) {
    fun common(key: String): String = source.getJSONObject("common").getString(key)
    fun section(group: String, key: String): String = source.getJSONObject(group).getString(key)
    fun destination(id: String, key: String): String = source.getJSONObject("destinations").getJSONObject(id).getString(key)
    fun view(id: String): String = source.getJSONObject("views").getString(id)
    fun field(label: String): String = source.getJSONObject("fields").getString(label)
    fun action(id: String, key: String): String = source.getJSONObject("actions").getJSONObject(id).getString(key)
    fun input(name: String): String = source.getJSONObject("inputs").getString(name)
    fun error(key: String): String = when (key) {
        "paymentUnavailable" -> section("payment", "unavailable")
        else -> if (key.startsWith(ANSWER)) section("answers", key.removePrefix(ANSWER)) else common(key)
    }
    private companion object { const val ANSWER = "answer." }
}

@Composable
fun WorkspaceHome(destinations: List<Destination>, content: WorkspaceContent, enabled: Boolean, open: (String) -> Unit,
                  assistant: (() -> Unit)? = null) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(content.common("workspace"), style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
        if (assistant != null) OutlinedButton(onClick = assistant, enabled = enabled) { Text(content.section("assistant", "open")) }
        destinations.forEach { destination ->
            Card(onClick = { open(destination.id) }, enabled = enabled, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(content.destination(destination.id, "title"), style = MaterialTheme.typography.titleMedium)
                    Text(content.destination(destination.id, "summary"), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

/** Renders the views of the top frame. Custom destination kinds supply [custom] above the declared views. */
@Composable
fun DestinationViews(state: NavigatorState, catalog: WorkspaceCatalog, content: WorkspaceContent, formatter: WorkspaceFormatter,
                     navigator: WorkspaceNavigator, onBack: () -> Unit = { navigator.back() }, custom: @Composable () -> Unit = {}) {
    val destination = state.destination ?: return
    val depth = state.frames.size - 1
    val frame = state.frames.lastOrNull() ?: return
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextButton(onClick = onBack) { Text(content.common("back")) }
        }
        Text(frame.title ?: content.destination(destination.id, "title"), style = MaterialTheme.typography.headlineSmall,
            modifier = Modifier.semantics { heading() })
        if (depth == 0) custom()
        frame.views.forEach { viewId ->
            val spec = catalog.views.getValue(viewId)
            val key = "$depth:$viewId"
            ViewSection(key, spec, state.views[key] ?: ViewState(), catalog, content, formatter, navigator)
        }
    }
    state.action?.let { ActionDialog(it, content, formatter, navigator) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ViewSection(key: String, spec: ViewSpec, state: ViewState, catalog: WorkspaceCatalog, content: WorkspaceContent,
                        formatter: WorkspaceFormatter, navigator: WorkspaceNavigator) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(content.view(spec.id), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
            if (spec.inputs.isEmpty() && !spec.manualOnly) TextButton(onClick = { navigator.load(key) }, enabled = !state.busy) { Text(content.common("refresh")) }
        }
        if (spec.inputs.isNotEmpty()) {
            spec.inputs.forEach { input ->
                InputField(input, state.inputs[input.name].orEmpty(), input.name in state.invalid, content, !state.busy) {
                    navigator.editViewInput(key, input.name, it)
                }
            }
            Button(onClick = { navigator.search(key) }, enabled = !state.busy) { Text(content.common("search")) }
        }
        spec.viewActions.forEach { actionId ->
            OutlinedButton(onClick = { navigator.startAction(key, actionId, null) }, enabled = !state.busy) {
                Text(content.action(actionId, "label"))
            }
        }
        state.error?.let { Text(content.error(it), color = MaterialTheme.colorScheme.error, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        if (state.loaded && state.error == null && state.rows.isEmpty() && !spec.manualOnly) Text(content.common("empty"))
        if (!spec.manualOnly) state.rows.forEach { row ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    spec.title?.let { path -> WorkspaceRows.text(row.data, path)?.let { Text(it.take(catalog.limits.name), style = MaterialTheme.typography.titleSmall) } }
                    spec.fields.forEach { field ->
                        val value = formatter.format(WorkspaceRows.value(row.data, field.path), field.format)
                        Text("${content.field(field.label)}: ${value ?: content.common("notProvided")}")
                    }
                    val actions = catalog.rowActions(spec, row.data)
                    val rowTitle = spec.title?.let { WorkspaceRows.text(row.data, it) }
                    if (actions.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        actions.forEach { action ->
                            val label = content.action(action.id, "label")
                            TextButton(onClick = { navigator.startAction(key, action.id, row) }, enabled = !state.busy,
                                modifier = Modifier.semantics { contentDescription = rowTitle?.let { content.common("rowAction").replace("{action}", label).replace("{row}", it.take(catalog.limits.name)) } ?: label }) {
                                Text(content.action(action.id, "label"))
                            }
                        }
                    }
                }
            }
        }
        if (state.truncated) Text(content.common("truncated"), color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (state.incomplete) Text(content.common("incomplete"), color = MaterialTheme.colorScheme.error)
        if (state.busy) Loading(content.common("loading"))
        if (state.cursor != null && !state.busy) Button(onClick = { navigator.load(key, more = true) }) { Text(content.common("loadMore")) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun InputField(input: InputSpec, value: String, invalid: Boolean, content: WorkspaceContent, enabled: Boolean, change: (String) -> Unit) {
    if (input.kind == InputKind.CHOICE) {
        Text(content.input(input.name), style = MaterialTheme.typography.labelLarge)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            input.choices.forEach { choice ->
                FilterChip(selected = value == choice, onClick = { change(choice) }, enabled = enabled, label = { Text(choice) })
            }
        }
        return
    }
    OutlinedTextField(value, { change(it.take(input.maxLength)) }, Modifier.fillMaxWidth(), enabled = enabled,
        label = { Text(content.input(input.name)) }, isError = invalid, singleLine = input.kind != InputKind.MULTILINE,
        supportingText = when {
            invalid -> ({ Text(content.common(if (value.isBlank()) "required" else "invalid")) })
            input.kind == InputKind.DATETIME -> ({ Text(content.common("datetimeHint")) })
            else -> null
        },
        keyboardOptions = KeyboardOptions(keyboardType = when (input.kind) {
            InputKind.NUMBER -> KeyboardType.Decimal; else -> KeyboardType.Text
        }))
}

@Composable
private fun ActionDialog(state: ActionState, content: WorkspaceContent, formatter: WorkspaceFormatter, navigator: WorkspaceNavigator) {
    val id = state.action.id
    AlertDialog(onDismissRequest = { navigator.dismissAction() },
        title = { Text(content.action(id, "confirmTitle")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when (state.step) {
                    ActionStep.EDIT -> {
                        Text(content.action(id, "confirmBody"))
                        state.action.inputs.forEach { input ->
                            InputField(input, state.inputs[input.name].orEmpty(), input.name in state.invalid, content, true) {
                                navigator.editActionInput(input.name, it)
                            }
                        }
                    }
                    ActionStep.RUNNING -> { Text(content.common("working")); Loading(content.common("loading")) }
                    ActionStep.DONE -> {
                        Text(content.common("done"), modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                        state.result.forEach { (label, value) -> Text("${content.field(label)}: $value") }
                    }
                    ActionStep.FAILED -> Text(content.error(state.error ?: "actionFailed"), color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                }
            }
        },
        confirmButton = {
            if (state.step == ActionStep.EDIT) Button(onClick = { navigator.submitAction() }) { Text(content.common("confirm")) }
        },
        dismissButton = {
            if (state.step != ActionStep.RUNNING) TextButton(onClick = { navigator.dismissAction() }) {
                Text(content.common(if (state.step == ActionStep.EDIT) "cancel" else "close"))
            }
        })
}
