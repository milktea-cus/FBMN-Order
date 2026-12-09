package vn.fbmn.control

internal object UpdateContract {
    // Build-time trusted Control origin only; no origin supplied by Dart, a
    // downloaded manifest or an inherited worker. Empty config never uses network.
    fun origin(value: String = BuildConfig.FBMN_CONTROL_RELEASE_ORIGIN): String {
        val uri = try { java.net.URI(value) } catch (_: Exception) { throw UpdateFailure("not_configured") }
        val host = uri.host ?: throw UpdateFailure("not_configured")
        if (uri.scheme != "https" || uri.rawAuthority != host || uri.rawUserInfo != null ||
            uri.rawQuery != null || uri.rawFragment != null || !uri.rawPath.isNullOrEmpty() ||
            !Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+").matches(host) ||
            !host.substringAfterLast('.').first().isLetter() ||
            host.contains("tando", ignoreCase = true) || host.contains("tan-do", ignoreCase = true)) {
            throw UpdateFailure("not_configured")
        }
        return value
    }
    const val MAX_APK = 100L * 1024 * 1024
    const val MAX_VERSION = 2100000000L
    private val hash = Regex("[a-f0-9]{64}")
    private val etag = Regex("\"[A-Za-z0-9_-]{1,128}\"")

    fun channel(packageName: String): String = when (packageName) {
        BuildConfig.FBMN_CONTROL_APPLICATION_ID -> "control"
        else -> throw UpdateFailure("wrong_package")
    }

    fun isHash(value: String): Boolean = hash.matches(value)
    fun isStrongEtag(value: String?): Boolean = value != null && etag.matches(value)
    fun path(channel: String, version: Long): String =
        "/v1/apps/$channel/download/$version.apk"

    fun validRange(contentRange: String?, length: Long?, start: Long, size: Long): Boolean =
        start > 0 && start < size && length == size - start &&
            contentRange == "bytes $start-" + (size - 1) + "/$size"

    fun validManifest(
        channel: String, packageName: String, app: String, manifestChannel: String,
        manifestPackage: String, version: Long, minimum: Long, size: Long,
        sha: String, signer: String, installedSigner: String, objectKey: String, download: String
    ): Boolean =
        app == channel && manifestChannel == channel && manifestPackage == packageName &&
            version in 1..MAX_VERSION && minimum in 1..version && size in 1..MAX_APK &&
            isHash(sha) && isHash(signer) && signer == installedSigner &&
            objectKey == "$channel/releases/$version/fbmn-$channel.apk" &&
            download == path(channel, version)
}

internal class UpdateFailure(val reason: String) : RuntimeException(reason)
