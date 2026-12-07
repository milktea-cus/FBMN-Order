package vn.tando.tando

import org.junit.Assert.*
import org.junit.Test

class UpdateContractTest {
    @Test fun channelIsolation() {
        assertEquals("admin", UpdateContract.channel("vn.tando.sales"))
        assertEquals("customer", UpdateContract.channel("vn.tando.order"))
        try {
            UpdateContract.channel("other")
            fail("Unknown package accepted")
        } catch (_: UpdateFailure) {}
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
        fun valid(pkg: String = "vn.tando.sales", cert: String = signer,
                  url: String = "/v1/apps/admin/download/2.apk",
                  min: Long = 1, size: Long = 100): Boolean =
            UpdateContract.validManifest("admin", "vn.tando.sales", "admin", "admin",
                pkg, 2, min, size, sha, cert, signer, "admin/releases/2/tando-admin.apk", url)
        assertTrue(valid())
        assertFalse(valid(pkg = "vn.tando.order"))
        assertFalse(valid(cert = sha))
        assertFalse(valid(url = "https://other.example/test.apk"))
        assertFalse(valid(url = "/v1/apps/customer/download/2.apk"))
        assertFalse(valid(min = 3))
        assertFalse(valid(size = UpdateContract.MAX_APK + 1))
    }
}
