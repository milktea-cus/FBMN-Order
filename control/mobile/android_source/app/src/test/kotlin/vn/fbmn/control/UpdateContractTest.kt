package vn.fbmn.control

import org.junit.Assert.*
import org.junit.Test

class UpdateContractTest {
    @Test fun channelIsolation() {
        assertEquals("control", UpdateContract.channel(BuildConfig.FBMN_CONTROL_APPLICATION_ID))
        for (pkg in listOf("vn.fbmn.order", "vn.tando.sales", "vn.tando.order", "other")) {
            try {
                UpdateContract.channel(pkg)
                fail("Non-Control package accepted")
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
        fun valid(pkg: String = BuildConfig.FBMN_CONTROL_APPLICATION_ID, cert: String = signer,
                  url: String = "/v1/apps/control/download/2.apk",
                  min: Long = 1, size: Long = 100): Boolean =
            UpdateContract.validManifest("control", BuildConfig.FBMN_CONTROL_APPLICATION_ID, "control", "control",
                pkg, 2, min, size, sha, cert, signer, "control/releases/2/fbmn-control.apk", url)
        assertTrue(valid())
        assertFalse(valid(pkg = "vn.fbmn.order"))
        assertFalse(valid(cert = sha))
        assertFalse(valid(url = "https://other.example/test.apk"))
        assertFalse(valid(url = "/v1/apps/customer/download/2.apk"))
        assertFalse(valid(min = 3))
        assertFalse(valid(size = UpdateContract.MAX_APK + 1))
    }
}
