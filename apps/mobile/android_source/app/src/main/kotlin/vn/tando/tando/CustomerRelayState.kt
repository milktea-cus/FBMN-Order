package vn.tando.tando

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

/** One non-exportable P-256 installation key for the shared Customer app.
 * Disk contains only a local generation and opaque binding metadata. FCM token,
 * challenge nonce and signed cleanup requests are RAM-only, never logged. */
internal object CustomerRelayState {
    private const val alias = "fbmn-customer-relay-installation-v1"
    private data class Pending(val generation:String, val revision:Int, val tokenHash:String, val until:Long)
    private data class Nonce(val value:String, val until:Long)
    private var preparing:String? = null
    private var preparedToken:Pair<String,String>? = null
    private var pending:Pending? = null
    private val nonces = LinkedHashMap<String,Nonce>()
    // Snapshot only the old identity and bounded epochs, never its session or token.
    private data class Cleanup(val until:Long, val state:JSONObject, val acknowledged:Int?, val pendingRevision:Int?)
    private var cleanup:Cleanup? = null
    private fun allowed(context:Context) = context.packageName == "vn.fbmn.order"
    private fun file(context:Context) = AtomicFile(File(context.noBackupFilesDir,"fbmn-customer-push-v1"))
    private fun hash(value:ByteArray) = MessageDigest.getInstance("SHA-256").digest(value)
        .joinToString("") { "%02x".format(it.toInt() and 0xff) }
    private fun hash(value:String) = hash(value.toByteArray(Charsets.UTF_8))
    private fun b64(value:ByteArray) = Base64.encodeToString(value,Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun read(context:Context):JSONObject {
        require(allowed(context))
        return try {
            val bytes=file(context).readFully(); require(bytes.size<=16384)
            JSONObject(bytes.toString(Charsets.UTF_8)).also { require(it.getInt("schemaVersion")==1) }
        } catch(_:FileNotFoundException) {
            JSONObject().put("schemaVersion",1).put("generation",UUID.randomUUID().toString())
                .put("active",false).put("bindingRevision",0).also { write(context,it) }
        }
    }
    private fun write(context:Context,value:JSONObject) {
        val target=file(context); val out=target.startWrite()
        try { out.write(value.toString().toByteArray(Charsets.UTF_8)); target.finishWrite(out) }
        catch(e:Exception) { target.failWrite(out); throw e }
    }
    private fun hasSession(context:Context,state:JSONObject):Boolean {
        val scope=state.optString("scope"); if(scope.isEmpty()) return false
        CustomerRelayContract.scopeInstance(scope)
        val slot="fbmn-auth-${hash(scope)}"
        return File(context.noBackupFilesDir,slot).isFile && store().containsAlias(slot)
    }
    private fun identity(create:Boolean):Pair<String,String> {
        var keys=store()
        if(!keys.containsAlias(alias)) {
            check(create)
            val generator=KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC,"AndroidKeyStore")
            generator.initialize(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256).build())
            generator.generateKeyPair(); keys=store()
        }
        val publicKey=keys.getCertificate(alias).publicKey.encoded
        return Pair(hash(publicKey),b64(publicKey))
    }
    private fun valid(context:Context,generation:String):JSONObject {
        val state=read(context)
        check(state.getString("generation")==generation && hasSession(context,state))
        check(state.getString("installationId")==identity(false).first)
        return state
    }
    @Synchronized fun begin(context:Context,scope:String,userId:String):Pair<String,String> {
        CustomerRelayContract.scopeInstance(scope); require(CustomerRelayContract.opaque.matches(userId))
        val state=read(context)
        // A new preparation must never inherit the previous login's cleanup capability.
        cleanup=null
        val identity=identity(!state.has("installationId"))
        if(state.has("installationId")) check(state.getString("installationId")==identity.first)
        if(state.optString("scope")!=scope || state.optString("userId")!=userId) {
            state.put("generation",UUID.randomUUID().toString()).put("active",false).put("bindingRevision",0)
            state.remove("tokenHash"); state.remove("marker"); pending=null; nonces.clear()
        }
        state.put("scope",scope).put("userId",userId).put("installationId",identity.first)
        check(hasSession(context,state)); write(context,state)
        preparing=UUID.randomUUID().toString(); preparedToken=null
        return Pair(state.getString("generation"),preparing!!)
    }
    @Synchronized fun prepared(context:Context,generation:String,requestId:String,token:String):Map<String,Any?>? {
        if(preparing!=requestId) return null
        val state=valid(context,generation); require(CustomerRelayContract.token.matches(token))
        preparedToken=Pair(generation,token)
        return mapOf("generation" to generation,"installationId" to state.getString("installationId"),
            "active" to state.getBoolean("active"),"bindingRevision" to state.getInt("bindingRevision"),
            "tokenCurrent" to (state.optString("tokenHash")==hash(token)))
    }
    private fun signed(state:JSONObject,endpoint:String,revision:Int,token:String?,challengeId:String?=null,nonce:String?=null):Map<String,Any?> {
        val identity=identity(false)
        check(state.getString("installationId")==identity.first)
        val instanceId=CustomerRelayContract.scopeInstance(state.getString("scope"))
        val requestId=UUID.randomUUID().toString()
        val time=SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",Locale.US).apply { timeZone=TimeZone.getTimeZone("UTC") }.format(Date())
        val message=CustomerRelayContract.canonical(endpoint,instanceId,requestId,time,identity.first,
            state.getString("userId"),revision,token,challengeId,nonce)
        val signature=Signature.getInstance("SHA256withECDSA").apply {
            initSign(store().getKey(alias,null) as PrivateKey); update(message.toByteArray(Charsets.UTF_8))
        }.sign()
        return mutableMapOf<String,Any?>("instanceId" to instanceId,"requestId" to requestId,"issuedAt" to time,
            "installationId" to identity.first,"publicKey" to identity.second,"userId" to state.getString("userId"),
            "expectedRevision" to revision,"signature" to b64(signature)).apply {
            if(token!=null) put("token",token)
            if(challengeId!=null) { put("challengeId",challengeId); put("challengeNonce",nonce) }
        }
    }
    @Synchronized fun proof(context:Context,generation:String,endpoint:String,revision:Int,challengeId:String?):Map<String,Any?>? {
        val state=valid(context,generation); require(revision in 0 until Int.MAX_VALUE)
        require(endpoint in setOf("status","challenge","register"))
        val token=if(endpoint=="status") null else (preparedToken?.takeIf { it.first==generation }?.second ?: error("Not prepared"))
        var nonce:String?=null
        if(challengeId!=null) {
            require(endpoint=="register")
            val p=pending ?: error("No challenge")
            check(p.generation==generation && p.revision==revision && p.tokenHash==hash(token!!) && p.until>System.currentTimeMillis())
            nonce=nonces[challengeId]?.takeIf { it.until>System.currentTimeMillis() }?.value ?: return null
        } else if(endpoint!="status") {
            pending=Pending(generation,revision,hash(token!!),System.currentTimeMillis()+120000)
            nonces.clear()
        }
        return signed(state,endpoint,revision,token,challengeId,nonce)
    }
    @Synchronized fun bind(context:Context,generation:String,revision:Int):Boolean {
        val state=valid(context,generation)
        val p=pending ?: return false
        if(p.generation!=generation || revision!=p.revision+1 || p.until<=System.currentTimeMillis()) return false
        state.put("active",true).put("bindingRevision",revision).put("tokenHash",p.tokenHash)
        write(context,state); pending=null; nonces.clear()
        FirebaseMessaging.getInstance().isAutoInitEnabled=true
        return true
    }
    @Synchronized fun current(context:Context,generation:String,revision:Int):Boolean {
        val state=valid(context,generation)
        val token=preparedToken?.takeIf { it.first==generation }?.second ?: return false
        return state.getBoolean("active") && state.getInt("bindingRevision")==revision && state.optString("tokenHash")==hash(token)
    }
    @Synchronized fun invalidate(context:Context) {
        val state=read(context)
        try {
            if(hasSession(context,state) && state.has("installationId")) {
                val acknowledged=state.getInt("bindingRevision").takeIf { state.getBoolean("active") && it>0 }
                val attempted=pending?.takeIf { it.generation==state.getString("generation") }?.revision
                // The register response may still be in flight. Retain only the old
                // identity and possible epochs; actual proofs are signed after drain.
                cleanup=if(acknowledged!=null || attempted!=null)
                    Cleanup(System.currentTimeMillis()+180000,JSONObject()
                        .put("scope",state.getString("scope")).put("userId",state.getString("userId"))
                        .put("installationId",state.getString("installationId")),acknowledged,attempted)
                    else null
            }
        }catch(_:Exception) { /* Local invalidation must not depend on remote cleanup. */ }
        state.put("generation",UUID.randomUUID().toString()).put("active",false).put("bindingRevision",0)
        for(key in listOf("scope","userId","tokenHash","marker")) state.remove(key)
        pending=null; preparedToken=null; preparing=null; nonces.clear()
        write(context,state)
        NotificationManagerCompat.from(context).cancelAll()
        if(FirebaseApp.getApps(context).isNotEmpty()) {
            try { FirebaseMessaging.getInstance().isAutoInitEnabled=false } catch(_:Exception) { }
        }
    }
    /**
     * Explicit all-scope recovery: the previous push file may be unreadable.
     * Never parse it or derive remote cleanup from untrusted metadata. Preserve
     * the installation key so a later authenticated login can reconcile its
     * remote revision normally. Invalidate all pending local work.
     */
    @Synchronized fun resetForRecovery(context:Context) {
        require(allowed(context))
        cleanup=null; pending=null; preparedToken=null; preparing=null; nonces.clear()
        val bytes=CustomerRelayContract.inactiveSnapshot(UUID.randomUUID().toString())
            .toByteArray(Charsets.UTF_8)
        val target=file(context)
        val out=target.startWrite()
        try {
            out.write(bytes)
            out.fd.sync()
        } catch(e:Exception) {
            target.failWrite(out)
            throw e
        }
        target.finishWrite(out)
        // AtomicFile may log a failed rename/sync instead of throwing.
        check(target.readFully().contentEquals(bytes)) { "Push recovery commit failed" }
        NotificationManagerCompat.from(context).cancelAll()
        if(FirebaseApp.getApps(context).isNotEmpty()) {
            FirebaseMessaging.getInstance().isAutoInitEnabled=false
        }
    }
    @Synchronized fun takeRevoke(context:Context):Map<String,Any?>? {
        require(allowed(context)); val old=cleanup; cleanup=null
        if(old==null || old.until<=System.currentTimeMillis() || hasSession(context,old.state)) return null
        // No session, nonce or register proof survives invalidation. A new begin
        // clears this one-use snapshot. Status must confirm an attempted epoch
        // before Flutter sends any revoke other than the acknowledged fallback.
        val revisions=CustomerRelayContract.cleanupRevisions(old.acknowledged,old.pendingRevision)
        return mapOf("scope" to old.state.getString("scope"),
            "status" to old.pendingRevision?.let { signed(old.state,"status",0,null) },
            "fallback" to old.acknowledged?.let { signed(old.state,"revoke",it,null) },
            "candidates" to revisions.map { signed(old.state,"revoke",it,null) })
    }
    @Synchronized fun marker(context:Context):String? {
        val state=read(context)
        return if(state.getBoolean("active") && hasSession(context,state)) state.optString("marker").takeIf { it.isNotEmpty() } else null
    }
    @Synchronized fun receive(context:Context,data:Map<String,String>):Boolean {
        val state=read(context)
        if(!hasSession(context,state)) return false
        val instanceId=CustomerRelayContract.scopeInstance(state.getString("scope"))
        val install=state.optString("installationId")
        if(install!=identity(false).first) return false
        if(data["kind"]=="token_proof") {
            val p=pending ?: return false
            if(p.generation==state.getString("generation") && p.until>System.currentTimeMillis() &&
                CustomerRelayContract.challenge(data,instanceId,install,p.revision)) {
                nonces.entries.removeAll { it.value.until<=System.currentTimeMillis() }
                if(nonces.size<4) nonces[data.getValue("challengeId")]=Nonce(data.getValue("nonce"),p.until)
            }
            return false
        }
        if(!state.getBoolean("active") || !CustomerRelayContract.refresh(data,instanceId,state.getInt("bindingRevision"))) return false
        state.put("marker",UUID.randomUUID().toString()); write(context,state)
        return true
    }
}
