package vn.tando.tando

import java.net.URI
import java.util.UUID

/** Pure wire contract shared by the Keystore bridge and JVM regression tests. */
internal object CustomerRelayContract {
    val installation = Regex("^[a-f0-9]{64}$")
    val instance = Regex("^[a-z][a-z0-9-]{1,62}$")
    val opaque = Regex("^[A-Za-z0-9_-]{1,100}$")
    val token = Regex("^[A-Za-z0-9:_-]{20,4096}$")
    private val nonce = Regex("^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$")
    private val timestamp = Regex("^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z$")
    // A reset snapshot is built from a fresh generation alone: no scope,
    // installation metadata, token hash, marker or previous revision survives.
    fun inactiveSnapshot(generation: String): String {
        require(UUID.fromString(generation).toString() == generation)
        return """{"schemaVersion":1,"generation":"$generation","active":false,"bindingRevision":0}"""
    }
    fun scopeInstance(scope: String): String {
        require(scope.length <= 640)
        val parts = scope.split('|')
        require(parts.size == 3 && instance.matches(parts[0]))
        val api = URI(parts[1]); val issuer = URI(parts[2])
        for (uri in listOf(api, issuer)) {
            require(uri.scheme == "https" && uri.host != null && uri.port == -1 &&
                uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null &&
                Regex("^[a-z0-9-]+(\\.[a-z0-9-]+)+$").matches(uri.host))
        }
        require(api.rawPath.isNullOrEmpty() && api.host != issuer.host &&
            Regex("^https://[a-z0-9.-]+(/[A-Za-z0-9_-]+)*$").matches(parts[2]))
        return parts[0]
    }
    fun canonical(endpoint: String, instanceId: String, requestId: String, issuedAt: String,
        installationId: String, userId: String, revision: Int, deviceToken: String?,
        challengeId: String? = null, challengeNonce: String? = null): String {
        require(endpoint in setOf("status", "challenge", "register", "revoke"))
        require(instance.matches(instanceId) && opaque.matches(requestId) && timestamp.matches(issuedAt) &&
            installation.matches(installationId) && opaque.matches(userId) && revision in 0 until Int.MAX_VALUE)
        val needsToken = endpoint == "register" || endpoint == "challenge"
        require(if (needsToken) deviceToken != null && token.matches(deviceToken) else deviceToken == null)
        require((challengeId == null) == (challengeNonce == null))
        if (challengeId != null) require(endpoint == "register" && opaque.matches(challengeId) && nonce.matches(challengeNonce!!))
        // Every string above is restricted to an ASCII alphabet excluding quotes,
        // slashes, backslashes and controls, so this is byte-identical to JSON.stringify.
        val values = mutableListOf<Any?>("fbmn-relay-v1", endpoint, instanceId, requestId, issuedAt,
            installationId, userId, revision, deviceToken)
        if (challengeId != null) { values.add(challengeId); values.add(challengeNonce) }
        return values.joinToString(prefix="[", postfix="]", separator=",") {
            when (it) { null -> "null"; is Int -> it.toString(); else -> "\"$it\"" }
        }
    }
    // A registration can only commit its signed expected revision + 1.
    // Include the base as well for recovery of an already-active remote row.
    // The caller MUST confirm the actual active revision before sending an
    // unacknowledged candidate; this list alone is not proof of commitment.
    fun cleanupRevisions(acknowledged:Int?, attempted:Int?):List<Int> =
        listOfNotNull(acknowledged,attempted,attempted?.takeIf { it<Int.MAX_VALUE-1 }?.plus(1))
            .filter { it in 1 until Int.MAX_VALUE }.distinct()
    fun refresh(data: Map<String,String>, instanceId: String, revision: Int): Boolean =
        revision > 0 && data.keys == setOf("kind", "instanceId", "bindingRevision") &&
            data["kind"] == "refresh" && data["instanceId"] == instanceId && data["bindingRevision"] == revision.toString()
    fun challenge(data: Map<String,String>, instanceId: String, installationId: String, revision: Int): Boolean =
        revision >= 0 && data.keys == setOf("kind", "instanceId", "bindingRevision", "installationId", "challengeId", "nonce") &&
            data["kind"] == "token_proof" && data["instanceId"] == instanceId &&
            data["installationId"] == installationId && data["bindingRevision"] == revision.toString() &&
            opaque.matches(data["challengeId"] ?: "") && nonce.matches(data["nonce"] ?: "")
}
