package com.mediconnect.nativeapp

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Temporary AWS credentials from the Cognito identity pool; never stored or logged. */
class TemporaryCredentials(val accessKeyId: String, val secretAccessKey: String, val sessionToken: String?)

/** Public storage settings: bucket endpoint and signing region come from configuration. */
data class StorageConfiguration(val endpoint: HttpUrl, val region: String)

/** AWS Signature Version 4 for a single S3 object PUT (protocol algorithm; no service URLs here). */
object AwsSigV4 {
    private const val ALGORITHM = "AWS4-HMAC-SHA256"
    private val stamp = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC)

    fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
    fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)
    private fun hmac(key: ByteArray, value: String): ByteArray =
        Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }.doFinal(value.toByteArray(Charsets.UTF_8))

    /** Returns every header the request must carry, including `Authorization`. Header names are lower case. */
    fun sign(method: String, url: HttpUrl, headers: Map<String, String>, payloadHash: String, credentials: TemporaryCredentials,
             region: String, service: String, time: Instant): Map<String, String> {
        val amzDate = stamp.format(time); val day = amzDate.substring(0, 8)
        val all = headers.mapKeys { it.key.lowercase() }.toMutableMap()
        all["host"] = url.host + if (url.port != HttpUrl.defaultPort(url.scheme)) ":${url.port}" else ""
        all["x-amz-date"] = amzDate
        all["x-amz-content-sha256"] = payloadHash
        credentials.sessionToken?.let { all["x-amz-security-token"] = it }
        val sorted = all.toSortedMap()
        val signedHeaders = sorted.keys.joinToString(";")
        val canonicalQuery = (0 until url.querySize).map { encode(url.queryParameterName(it)) to encode(url.queryParameterValue(it) ?: "") }
            .sortedWith(compareBy({ it.first }, { it.second })).joinToString("&") { "${it.first}=${it.second}" }
        val canonicalPath = url.encodedPath
        val canonical = listOf(method, canonicalPath, canonicalQuery,
            sorted.entries.joinToString("") { "${it.key}:${it.value.trim().replace(Regex(" +"), " ")}\n" },
            signedHeaders, payloadHash).joinToString("\n")
        val scope = "$day/$region/$service/aws4_request"
        val toSign = listOf(ALGORITHM, amzDate, scope, hex(sha256(canonical.toByteArray(Charsets.UTF_8)))).joinToString("\n")
        var key = hmac("AWS4${credentials.secretAccessKey}".toByteArray(Charsets.UTF_8), day)
        key = hmac(key, region); key = hmac(key, service); key = hmac(key, "aws4_request")
        val signature = hex(hmac(key, toSign))
        val result = sorted.toMutableMap()
        result.remove("host")
        result["authorization"] = "$ALGORITHM Credential=${credentials.accessKeyId}/$scope, SignedHeaders=$signedHeaders, Signature=$signature"
        return result
    }

    private fun encode(value: String): String = java.net.URLEncoder.encode(value, "UTF-8")
        .replace("+", "%20").replace("*", "%2A").replace("%7E", "~")
}

fun interface CredentialSource { suspend fun credentials(): TemporaryCredentials }

interface AvatarStorage { suspend fun put(key: String, bytes: ByteArray, contentType: String, tagging: String) }

class S3AvatarStorage(private val storage: StorageConfiguration, private val credentials: CredentialSource,
                      private val client: OkHttpClient, private val now: () -> Instant = { Instant.now() }) : AvatarStorage {
    override suspend fun put(key: String, bytes: ByteArray, contentType: String, tagging: String) {
        require(key.matches(Regex("[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)+")))
        val url = storage.endpoint.newBuilder().apply { key.split('/').forEach { addPathSegment(it) } }.build()
        val headers = AwsSigV4.sign("PUT", url, mapOf("content-type" to contentType, "x-amz-tagging" to tagging),
            AwsSigV4.hex(AwsSigV4.sha256(bytes)), credentials.credentials(), storage.region, "s3", now())
        val request = Request.Builder().url(url).put(bytes.toRequestBody(contentType.toMediaType()))
            .apply { headers.forEach { (name, value) -> header(name, value) } }.build()
        suspendCancellableCoroutine { continuation ->
            val call: Call = client.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) { if (continuation.isActive) continuation.resumeWithException(ApiFailure()) }
                override fun onResponse(call: Call, response: Response) {
                    response.use { if (continuation.isActive) {
                        if (it.isSuccessful) continuation.resume(Unit) else continuation.resumeWithException(ApiFailure(it.code))
                    } }
                }
            })
        }
    }
}

enum class AvatarStep { IDLE, UPLOADING, SAVED, REJECTED, FAILED, UNAVAILABLE }
data class AvatarState(val step: AvatarStep = AvatarStep.IDLE, val suspended: Boolean = false)

/** Validates the picked image, uploads it, writes the key to the profile and confirms it by readback. */
class AvatarController(private val storage: AvatarStorage?, private val transport: FeatureTransport?, private val contract: AvatarContract?,
                       private val profile: ProfileContract?, private val updatePath: String?, scope: CoroutineScope)
    : FeatureController<AvatarState>(AvatarState(), scope) {
    fun open(identity: Identity) {
        close()
        if (identity.role != Role.PATIENT) return
        owner = identity
        if (storage == null) mutable.value = AvatarState(AvatarStep.UNAVAILABLE)
    }

    fun upload(bytes: ByteArray, declaredType: String?) {
        val storage = storage ?: return; val transport = transport ?: return; val contract = contract ?: return
        val profile = profile ?: return; val updatePath = updatePath ?: return
        if (mutable.value.step == AvatarStep.UPLOADING || owner == null) { bytes.fill(0); return }
        val type = imageType(bytes)
        if (type == null || bytes.size > contract.maxBytes || type !in contract.mimeTypes || (declaredType != null && declaredType != type)) {
            bytes.fill(0); mutable.value = AvatarState(AvatarStep.REJECTED); return
        }
        mutable.value = AvatarState(AvatarStep.UPLOADING)
        launch({ token, identity ->
            try {
                val key = "${contract.keyPrefix}/${identity.subject}/${contract.fileName}.${if (type == "image/png") "png" else "jpg"}"
                storage.put(key, bytes, type, contract.tagging)
                if (!current(token)) return@launch
                transport.call(identity, profile.service, "$updatePath/${identity.subject}",
                    body = JSONObject().put(contract.profileField, key), method = NativeHttpMethod.PUT)
                if (!current(token)) return@launch
                val path = profile.readPath + if (profile.appendSubject) "/${identity.subject}" else ""
                val row = JSONObject(transport.call(identity, profile.service, path).body)
                if (!current(token)) return@launch
                require(row.optString(profile.subjectField) == identity.subject)
                val stored = row.opt(contract.profileField) as? String
                mutable.value = AvatarState(if (stored != null && stored.contains(key)) AvatarStep.SAVED else AvatarStep.FAILED)
            } finally { bytes.fill(0) }
        }) { failure -> mutable.value = AvatarState(AvatarStep.FAILED, (failure as? ApiFailure)?.code == ServerCodes.ACCOUNT_SUSPENDED) }
    }

    companion object {
        /** Content sniffing: only JPEG and PNG signatures are accepted, whatever the picker reports. */
        fun imageType(bytes: ByteArray): String? = when {
            bytes.size > 3 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() && bytes[2] == 0xFF.toByte() -> "image/jpeg"
            bytes.size > 8 && bytes.copyOfRange(0, 8).contentEquals(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)) -> "image/png"
            else -> null
        }
    }
}
