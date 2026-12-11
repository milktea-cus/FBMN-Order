package vn.tando.tando

import org.junit.Assert.*
import org.junit.Test

class UpdateContractTest {
    @Test fun channelIsolation() {
        assertEquals("admin", UpdateContract.channel(BuildConfig.FBMN_ADMIN_APPLICATION_ID))
        for (pkg in listOf("vn.fbmn.order", "vn.tando.sales", "vn.tando.order", "other")) {
            try {
                UpdateContract.channel(pkg)
                fail("Non-Admin package accepted")
            } catch (_: UpdateFailure) {}
        }
    }

    @Test fun originRequiresIndependentHttpsTarget() {
        assertEquals("https://apk.example.com", UpdateContract.origin("https://apk.example.com"))
        for (origin in listOf("", "http://apk.example.com", "https://apk.example.com/path",
            "https://tando-apk-release.tando-release-vn.workers.dev", "https://user@apk.example.com",
            "https://127.0.0.1", "https://apk.example.com?token=secret")) {
            try {
                UpdateContract.origin(origin)
                fail("Unsafe release origin accepted")
            } catch (_: UpdateFailure) {}
        }
    }

    @Test fun resumeRequiresExactRepresentation() {
        assertTrue(UpdateContract.isStrongEtag("\"abcd1234\""))
        assertFalse(UpdateContract.isStrongEtag("W/\"abcd\""))
        assertFalse(UpdateContract.isStrongEtag(null))
        assertTrue(UpdateContract.validRange("bytes 5-9/10", 5, 5, 10))
        assertFalse(UpdateContract.validRange("bytes 0-9/10", 10, 5, 10))
        assertFalse(UpdateContract.validRange("bytes 5-9/11", 5, 5, 10))
        assertFalse(UpdateContract.validRange("bytes 5-8/10", 4, 5, 10))
        assertFalse(UpdateContract.validRange("bytes 0-9/10", 10, 0, 10))
    }

    @Test fun manifestRequiresInstalledIdentityAndExactPath() {
        val sha = "a".repeat(64)
        val signer = "b".repeat(64)
        fun valid(pkg: String = BuildConfig.FBMN_ADMIN_APPLICATION_ID, cert: String = signer,
                  url: String = "/v1/apps/admin/download/2.apk",
                  min: Long = 1, size: Long = 100,
                  key: String = "admin/releases/2/fbmn-admin.apk"): Boolean =
            UpdateContract.validManifest("admin", BuildConfig.FBMN_ADMIN_APPLICATION_ID, "admin", "admin",
                pkg, 2, min, size, sha, cert, signer, key, url)
        assertTrue(valid())
        assertFalse(valid(key = "admin/releases/2/tando-admin.apk"))
        assertFalse(valid(key = "admin/releases/3/fbmn-admin.apk"))
        assertFalse(valid(pkg = "vn.fbmn.order"))
        assertFalse(valid(cert = sha))
        assertFalse(valid(url = "https://other.example/test.apk"))
        assertFalse(valid(url = "/v1/apps/customer/download/2.apk"))
        assertFalse(valid(min = 3))
        assertFalse(valid(size = UpdateContract.MAX_APK + 1))
    }
}
