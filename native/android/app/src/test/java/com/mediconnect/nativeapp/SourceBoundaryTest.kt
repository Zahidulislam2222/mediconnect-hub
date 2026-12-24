package com.mediconnect.nativeapp

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * G2: provider URLs, regions, pool IDs and keys come only from configuration. This scans every main Kotlin source
 * file for literals that would bypass the typed configuration boundary.
 */
class SourceBoundaryTest {
    private val sources = File("src/main/java").walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()
    private val forbidden = mapOf(
        "URL" to Regex("""https?://"""),
        "AWS host" to Regex("""amazonaws\.com|amazoncognito\.com"""),
        "cloud region" to Regex("""\b(us|eu|ap|ca|sa|me|af)-(east|west|central|north|south|northeast|southeast)-[0-9]\b"""),
        "Cognito pool ID" to Regex("""\b[a-z]{2}-[a-z]+-[0-9]_[A-Za-z0-9]{6,}\b"""),
        "AWS access key" to Regex("""\b(AKIA|ASIA)[A-Z0-9]{16}\b"""),
        "Stripe key" to Regex("""\b(pk|sk|rk)_(live|test)_[A-Za-z0-9]+"""),
    )

    @Test fun mainSourcesHoldNoProviderUrlsRegionsOrKeys() {
        assertTrue("main sources not found from ${File(".").absolutePath}", sources.size > 20)
        val findings = sources.flatMap { file ->
            file.readLines().withIndex().flatMap { (line, text) ->
                forbidden.filter { (_, pattern) -> pattern.containsMatchIn(text) }.map { (name, _) -> "${file.name}:${line + 1} $name" }
            }
        }
        assertEquals(emptyList<String>(), findings)
    }

    @Test fun theScanDetectsEachForbiddenKind() {
        val samples = listOf("val u = \"https://example.test\"", "bucket.s3.amazonaws.com", "region = \"eu-central-1\"",
            "us-east-1_AbCdEf123", "AKIAIOSFODNN7EXAMPLE", "pk_test_synthetic")
        samples.forEach { sample -> assertTrue(sample, forbidden.values.any { it.containsMatchIn(sample) }) }
    }
}
