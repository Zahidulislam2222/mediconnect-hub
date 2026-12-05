package com.mediconnect.nativeapp

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import java.time.ZoneId

/** Chooses the screen for the open destination. Declared views render through the generic engine. */
@Composable
fun DestinationScreen(state: NavigatorState, model: WorkspaceModel, activity: ComponentActivity) {
    val destination = state.destination ?: return
    val catalog = model.catalog ?: return
    val content = model.workspaceContent
    val locale = LocalConfiguration.current.locales[0]
    val formatter = remember(locale, catalog) {
        WorkspaceFormatter(locale, ZoneId.systemDefault(), catalog.currency, content.common("yes"), content.common("no"))
    }
    DestinationViews(state, catalog, content, formatter, model.navigator, model::back) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(content.common("demoNotice"), color = MaterialTheme.colorScheme.onSurfaceVariant)
            when (destination.kind) {
                DestinationKind.CONSULTATION -> {
                    Text(content.section("consultation", "videoDeferred"))
                    val messages = model.destinations().firstOrNull { it.kind == DestinationKind.MESSAGES }
                    if (messages != null) Button(onClick = { model.openDestination(messages.id) }) {
                        Text(content.section("consultation", "openMessages"))
                    }
                }
                DestinationKind.BOOKING -> BookingPanel(model)
                DestinationKind.MESSAGES -> MessagesPanel(model)
                DestinationKind.SYMPTOMS -> SymptomsPanel(model)
                DestinationKind.SETTINGS -> SettingsPanel(model, activity)
                DestinationKind.SCAN -> ScanPanel(model, activity)
                DestinationKind.VIEWS, DestinationKind.LIBRARY -> Unit
            }
        }
    }
}
