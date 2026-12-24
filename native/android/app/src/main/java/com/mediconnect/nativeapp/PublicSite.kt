package com.mediconnect.nativeapp

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import org.json.JSONObject

data class PublicSection(val title: String, val body: String)
data class PublicPage(val id: String, val eyebrow: String, val title: String, val intro: String, val sections: List<PublicSection>)

/** Canonical public pages (`src/content/public-site.json`): about, services, for clinicians, help and contact. */
class PublicSite(source: JSONObject) {
    private fun text(row: JSONObject, key: String) = (row.get(key) as? String)?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException()
    val status = text(source, "status")
    val backLabel = text(source, "backLabel")
    val contactLabel = text(source, "contactLabel")
    /** The web's navigation order, then contact. `/storyboard` redirects to about on the web. */
    val pages: List<PublicPage>
    val labels: Map<String, String>

    init {
        val navigation = source.getJSONArray("navigation")
        labels = (0 until navigation.length()).associate { navigation.getJSONObject(it).let { item -> text(item, "id") to text(item, "label") } } +
            ("contact" to contactLabel)
        val rows = source.getJSONObject("pages")
        pages = labels.keys.map { id ->
            val row = rows.getJSONObject(id)
            val sections = row.getJSONArray("sections")
            PublicPage(id, text(row, "eyebrow"), text(row, "title"), text(row, "intro"),
                (0 until sections.length()).map { sections.getJSONObject(it).let { s -> PublicSection(text(s, "title"), text(s, "body")) } }
                    .also { require(it.isNotEmpty()) })
        }
        require(pages.map { it.id }.toSet() == setOf("about", "services", "clinicians", "help", "contact"))
    }
}

@Composable
fun PublicPageScreen(page: PublicPage, site: PublicSite, onBack: () -> Unit) {
    BackHandler(onBack = onBack)
    Scaffold { inset ->
        LazyColumn(Modifier.fillMaxSize().padding(inset), contentPadding = PaddingValues(24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            item { TextButton(onClick = onBack) { Text(site.backLabel) } }
            item { Text(page.eyebrow, style = MaterialTheme.typography.labelLarge) }
            item { Text(page.title, style = MaterialTheme.typography.headlineMedium, modifier = Modifier.semantics { heading() }) }
            item { Text(page.intro, style = MaterialTheme.typography.titleMedium) }
            items(page.sections) { section ->
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(section.title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
                    Text(section.body, style = MaterialTheme.typography.bodyLarge)
                }
            }
            item { Text(site.status, style = MaterialTheme.typography.bodyMedium) }
        }
    }
}
