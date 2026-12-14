package vn.tando.tando

import org.junit.Assert.*
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec

class CustomerRelayContractTest {
    private val installation="a".repeat(64)
    @Test fun recoverySnapshotContainsOnlyFreshInactiveState() {
        val generation="f1712ad1-98fe-4c01-a71e-c3cc6e9e21ee"
        assertEquals("""{"schemaVersion":1,"generation":"$generation","active":false,"bindingRevision":0}""",
            CustomerRelayContract.inactiveSnapshot(generation))
        assertNotEquals(CustomerRelayContract.inactiveSnapshot(generation),
            CustomerRelayContract.inactiveSnapshot("f1712ad1-98fe-4c01-a71e-c3cc6e9e21ef"))
        assertThrows(IllegalArgumentException::class.java) {
            CustomerRelayContract.inactiveSnapshot("corrupt")
        }
    }
    @Test fun canonicalArrayMatchesRelayAndUsesDerEcdsa() {
        val text=CustomerRelayContract.canonical("status","npp-a","request-a","2026-12-09T00:00:00.000Z",installation,"customer-a",0,null)
        assertEquals("[\"fbmn-relay-v1\",\"status\",\"npp-a\",\"request-a\",\"2026-12-09T00:00:00.000Z\",\"$installation\",\"customer-a\",0,null]",text)
        val key=KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val bytes=Signature.getInstance("SHA256withECDSA").apply { initSign(key.private); update(text.toByteArray()) }.sign()
        assertEquals(0x30,bytes[0].toInt())
        assertTrue(Signature.getInstance("SHA256withECDSA").apply { initVerify(key.public); update(text.toByteArray()) }.verify(bytes))
        assertFalse(Signature.getInstance("SHA256withECDSA").apply { initVerify(key.public); update(text.replace("npp-a","npp-b").toByteArray()) }.verify(bytes))
    }
    @Test fun cleanupOnlySignsKnownAndPossibleCasEpochs() {
        assertEquals(listOf(1),CustomerRelayContract.cleanupRevisions(null,0))
        assertEquals(listOf(4,5),CustomerRelayContract.cleanupRevisions(4,4))
        assertEquals(listOf(2,7,8),CustomerRelayContract.cleanupRevisions(2,7))
        assertEquals(listOf(4),CustomerRelayContract.cleanupRevisions(4,null))
        assertEquals(listOf(Int.MAX_VALUE-1),CustomerRelayContract.cleanupRevisions(null,Int.MAX_VALUE-1))
        assertTrue(CustomerRelayContract.cleanupRevisions(null,null).isEmpty())
    }
    @Test fun staleOrForeignRefreshCannotReachTheCurrentBinding() {
        val data=mapOf("kind" to "refresh","instanceId" to "npp-a","bindingRevision" to "7")
        assertTrue(CustomerRelayContract.refresh(data,"npp-a",7))
        assertFalse(CustomerRelayContract.refresh(data,"npp-b",7))
        assertFalse(CustomerRelayContract.refresh(data,"npp-a",8))
        assertFalse(CustomerRelayContract.refresh(data+mapOf("orderId" to "private"),"npp-a",7))
        assertFalse(CustomerRelayContract.refresh(data+mapOf("bindingRevision" to "07"),"npp-a",7))
    }
    @Test fun nonceIsAcceptedOnlyForTheExactPendingInstallationAndRevision() {
        val data=mapOf("kind" to "token_proof","instanceId" to "npp-a","installationId" to installation,
            "bindingRevision" to "0","challengeId" to "challenge-a","nonce" to "A".repeat(43))
        assertTrue(CustomerRelayContract.challenge(data,"npp-a",installation,0))
        assertFalse(CustomerRelayContract.challenge(data,"npp-b",installation,0))
        assertFalse(CustomerRelayContract.challenge(data,"npp-a","b".repeat(64),0))
        assertFalse(CustomerRelayContract.challenge(data,"npp-a",installation,1))
        assertFalse(CustomerRelayContract.refresh(data,"npp-a",1))
    }
    @Test fun onlyAnExplicitNamespaceCanSelectAnEncryptedCustomerSession() {
        assertEquals("npp-a",CustomerRelayContract.scopeInstance("npp-a|https://api.example.com|https://auth.example.com/db/auth"))
        for(scope in listOf("npp-a|http://api.example.com|https://auth.example.com/db/auth",
            "npp-a|https://api.example.com/private|https://auth.example.com/db/auth",
            "npp-a|https://api.example.com|https://user@auth.example.com/db/auth")) {
            assertThrows(IllegalArgumentException::class.java) { CustomerRelayContract.scopeInstance(scope) }
        }
    }
}
