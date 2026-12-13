package vn.tando.tando

import org.junit.Assert.*
import org.junit.Test
import java.nio.file.Files

class OrderExportContractTest {
    @Test fun cleanupUsesElapsedAgeNotWallClockAndRetainsFilesAfterReboot() {
        val cache = Files.createTempDirectory("tando-export-test").toFile()
        try {
            val ttl = 24L * 60 * 60 * 1000
            val now = ttl * 3
            val root = java.io.File(cache, "tando_exports").apply { check(mkdir()) }
            fun export(name: String, stamp: Long?): java.io.File {
                val folder = java.io.File(root, name).apply { check(mkdir()) }
                java.io.File(folder, "fixture.png").writeText("synthetic")
                if (stamp != null) java.io.File(folder, ".elapsed").writeText(stamp.toString())
                return folder
            }
            val expired = export("expired", now - ttl)
            val recent = export("recent", now - 1000)
            val rebooted = export("rebooted", now + ttl)
            val legacy = export("legacy", null)
            val corrupt = export("corrupt", null)
            java.io.File(corrupt, ".elapsed").writeText("invalid")
            val other = java.io.File(cache, "other-cache").apply { check(mkdir()) }
            // Arbitrarily old wall timestamps must not cause premature removal.
            for (folder in listOf(recent, rebooted, legacy, corrupt, other)) {
                check(folder.setLastModified(1000L))
            }
            OrderExport.pruneExpired(cache, now)
            assertFalse(expired.exists())
            for (folder in listOf(recent, rebooted, legacy, corrupt, other)) {
                assertTrue(folder.isDirectory)
            }
            // A process restart does not lose the persisted grace marker.
            OrderExport.pruneExpired(cache, now + ttl - 1001)
            assertTrue(recent.exists())
            assertTrue(rebooted.exists())
            OrderExport.pruneExpired(cache, now + ttl)
            for (folder in listOf(recent, rebooted, legacy, corrupt)) {
                assertFalse(folder.exists())
            }
            assertTrue(other.isDirectory)
        } finally { cache.deleteRecursively() }
    }

    @Test fun invitationQuotaCannotExhaustOrderExportsOrDeleteTheirFiles() {
        val root = Files.createTempDirectory("fbmn-export-quota").toFile()
        try {
            repeat(16) { index ->
                val dir = java.io.File(root, "invite-$index").apply { check(mkdir()) }
                java.io.File(dir, "fbmn-moi-khach-hang.png").writeText("fixture")
            }
            assertFalse(OrderExport.hasCapacity(root, true))
            assertTrue(OrderExport.hasCapacity(root, false))
            repeat(32) { index ->
                val dir = java.io.File(root, "order-$index").apply { check(mkdir()) }
                java.io.File(dir, "don-hang.pdf").writeText("fixture")
            }
            assertFalse(OrderExport.hasCapacity(root, false))
            assertEquals(16, OrderExport.retainedFor(root, true).size)
            assertEquals(32, OrderExport.retainedFor(root, false).size)
            assertEquals(48, root.listFiles()!!.size)
        } finally { root.deleteRecursively() }
    }

    @Test fun receiptStylesAreBoundedAndDoNotInterpretCustomerText() {
        val raw = listOf(
            mapOf("start" to 0, "end" to 4, "role" to "title"),
            mapOf("start" to 8, "end" to 15, "role" to "total")
        )
        assertEquals(listOf(OrderExport.ReceiptStyle(0, 4, "title"),
            OrderExport.ReceiptStyle(8, 15, "total")), OrderExport.parseStyles(raw, 15))
        assertTrue(OrderExport.parseStyles(null, 15).isEmpty())
        for (bad in listOf(
            listOf(mapOf("start" to -1, "end" to 4, "role" to "title")),
            listOf(mapOf("start" to 0, "end" to 16, "role" to "title")),
            listOf(mapOf("start" to 4, "end" to 4, "role" to "title")),
            listOf(mapOf("start" to 0, "end" to 4, "role" to "unknown")),
            raw + mapOf("start" to 12, "end" to 15, "role" to "total"),
            listOf("not a range")
        )) {
            assertTrue(runCatching { OrderExport.parseStyles(bad, 15) }.isFailure)
        }
    }

    @Test fun formatIsBoundToApplicationIdentity() {
        assertTrue(OrderExport.allowedFormat(BuildConfig.FBMN_ADMIN_APPLICATION_ID, "png"))
        assertTrue(OrderExport.allowedFormat(BuildConfig.FBMN_ADMIN_APPLICATION_ID, "pdf"))
        assertTrue(OrderExport.allowedFormat("vn.fbmn.order", "png"))
        assertFalse(OrderExport.allowedFormat("vn.fbmn.order", "pdf"))
        for (format in listOf(null, "", "PNG", "txt", "../pdf")) {
            assertFalse(OrderExport.allowedFormat(BuildConfig.FBMN_ADMIN_APPLICATION_ID, format))
            assertFalse(OrderExport.allowedFormat("vn.fbmn.order", format))
        }
        for (retired in listOf("vn.tando.sales", "vn.tando.order", "vn.fbmn.control", "unknown")) {
            assertFalse(OrderExport.allowedFormat(retired, "png"))
            assertFalse(OrderExport.allowedFormat(retired, "pdf"))
        }
    }
}
