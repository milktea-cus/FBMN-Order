package vn.tando.tando

internal object UpdateContract {
    const val ORIGIN = "https://tando-apk-release.tando-release-vn.workers.dev"
    const val MAX_APK = 100L * 1024 * 1024
    const val MAX_VERSION = 2100000000L
    private val hash = Regex("[a-f0-9]{64}")
    private val etag = Regex("\"[A-Za-z0-9_-]{1,128}\"")

    fun channel(packageName: String): String = when (packageName) {
        "vn.tando.sales" -> "admin"
        "vn.tando.order" -> "customer"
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
            objectKey == "$channel/releases/$version/tando-$channel.apk" &&
            download == path(channel, version)
}

internal class UpdateFailure(val reason: String) : RuntimeException(reason)
