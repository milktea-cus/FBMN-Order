package vn.tando.tando

import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import org.junit.Assert.*
import org.junit.Test

class CustomerInviteExportTest {
    @Test fun qrIsStableAndDecodesToExactPublicLink() {
        val link = "https://links.example.com/npp/ABC-123"
        for (size in listOf(768, 900)) {
            val qr = CustomerInviteExport.matrix(link, size)
            assertEquals(qr, CustomerInviteExport.matrix(link, size))
            val pixels = IntArray(qr.width * qr.height) { i ->
                if (qr[i % qr.width, i / qr.width]) 0xff000000.toInt() else 0xffffffff.toInt()
            }
            val source = RGBLuminanceSource(qr.width, qr.height, pixels)
            assertEquals(link, QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source))).text)
            for (i in 0 until size) {
                assertFalse(qr[i, 0])
                assertFalse(qr[0, i])
                assertFalse(qr[i, size - 1])
                assertFalse(qr[size - 1, i])
            }
        }
    }

    @Test fun eachSavedFileHasItsOwnSafeName() {
        val names = (1..100).map { CustomerInviteExport.newFilename("png") }
        assertEquals(names.size, names.toSet().size)
        for (name in names) {
            assertTrue(Regex("^fbmn-moi-khach-hang-[a-f0-9-]{36}\\.png$").matches(name))
        }
        assertTrue(CustomerInviteExport.newFilename("pdf").endsWith(".pdf"))
        assertTrue(runCatching { CustomerInviteExport.newFilename("../png") }.isFailure)
    }

    @Test fun legacySavePublishesOnlyCompleteNewFilesWithoutShareCache() {
        val folder = java.nio.file.Files.createTempDirectory("fbmn-invite-save").toFile()
        try {
            val name = CustomerInviteExport.newFilename("png")
            val expected = java.io.File(java.io.File(folder, name.substringBeforeLast('.')), name)
            val saved = CustomerInviteExport.saveLegacy(folder, name) { output ->
                assertFalse(expected.exists())
                output.write(byteArrayOf(1, 2, 3))
                assertFalse(expected.exists())
            }
            assertEquals(expected, saved)
            assertArrayEquals(byteArrayOf(1, 2, 3), saved.readBytes())
            assertTrue(runCatching {
                CustomerInviteExport.saveLegacy(folder, name) { it.write(4) }
            }.isFailure)
            assertArrayEquals(byteArrayOf(1, 2, 3), saved.readBytes())
            val failed = CustomerInviteExport.newFilename("pdf")
            assertTrue(runCatching {
                CustomerInviteExport.saveLegacy(folder, failed) {
                    it.write(7)
                    error("simulated write failure")
                }
            }.isFailure)
            assertFalse(java.io.File(folder, failed.substringBeforeLast('.')).exists())
        } finally { folder.deleteRecursively() }
    }

    @Test fun onlyBoundedPublicLinksAndNames() {
        for (invalid in listOf(null, "", "http://links.example.com/npp/ABC", "https://links.example.com/npp/ABC?x=1",
            "https://user@links.example.com/npp/ABC", "https://links.example.com/npp/../ABC")) {
            assertFalse(CustomerInviteExport.validLink(invalid))
        }
        assertTrue(CustomerInviteExport.validLink("https://links.example.com/npp/ABC"))
        assertTrue(CustomerInviteExport.validName("Nhà phân phối Miền Nam"))
        for (invalid in listOf(null, "", " padded", "bad\nname", "a".repeat(101))) {
            assertFalse(CustomerInviteExport.validName(invalid))
        }
    }
}
