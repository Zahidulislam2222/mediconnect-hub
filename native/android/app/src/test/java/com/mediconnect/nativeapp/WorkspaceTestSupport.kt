package com.mediconnect.nativeapp

import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.json.JSONObject
import java.time.Instant

/** Shared fixtures for workspace tests. Synthetic identifiers only. */
object WorkspaceTestSupport {
    fun resource(name: String) = javaClass.classLoader!!.getResourceAsStream(name)!!.bufferedReader().use { it.readText() }
    fun catalogSource() = JSONObject(resource("mobile-workspace-android.json"))
    fun catalog() = WorkspaceCatalog(catalogSource())
    fun content() = WorkspaceContent(JSONObject(resource("mobile-workspace-android-content.json")))
    fun identity(role: Role = Role.PATIENT, subject: String = "test-$role".lowercase()) =
        Identity(subject, role, Instant.now().plusSeconds(600))

    private val certificate = HeldCertificate.Builder().addSubjectAlternativeName("localhost").build()
    val serverCertificates: HandshakeCertificates = HandshakeCertificates.Builder().heldCertificate(certificate).build()
    private val clientCertificates = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()

    /** A configuration whose every service points at the HTTPS mock server. */
    fun config(server: MockWebServer, residency: String = "US"): MobileConfiguration {
        val source = JSONObject(resource("mobile-config.example.json"))
        val region = source.getJSONObject("regions").getJSONObject(residency)
        val awsRegion = if (residency == "US") "us-east-1" else "eu-central-1"
        region.put("awsRegion", awsRegion).put("userPoolId", "${awsRegion}_testpool")
            .put("clientId", "testclient").put("issuer", "https://example.test/testpool")
        val services = region.getJSONObject("services")
        services.keys().asSequence().toList().forEach { services.put(it, server.url("/").toString()) }
        return MobileConfiguration(source, residency)
    }

    fun api(server: MockWebServer, identity: Identity, residency: String = "US", onAccountClosing: (String) -> Unit = {}): NativeApi {
        val config = config(server, residency)
        val client = NativeHttp.client(config).newBuilder()
            .sslSocketFactory(clientCertificates.sslSocketFactory(), clientCertificates.trustManager).build()
        return NativeApi(config, object : SessionProvider {
            override suspend fun fetch() = SessionAccess(identity, "test-token")
        }, client, onAccountClosing)
    }

    fun startHttps(server: MockWebServer) { server.useHttps(serverCertificates.sslSocketFactory(), false); server.start() }
}
