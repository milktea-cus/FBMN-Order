package vn.tando.tando

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.AtomicFile
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.util.UUID

private const val PUSH_CHANNEL = "tando-orders-v1"
private const val PUSH_PERMISSION = 8120
private val opaqueId = Regex("^[A-Za-z0-9_-]{1,100}$")
private object PushSignal { @Volatile var listener: (() -> Unit)? = null }
private fun displayGeneric(context:Context,id:String) {
    if(!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
    if(Build.VERSION.SDK_INT>=33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED) return
    val manager=context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if(Build.VERSION.SDK_INT>=26) manager.createNotificationChannel(
        NotificationChannel(PUSH_CHANNEL,"Đơn hàng FBMN",NotificationManager.IMPORTANCE_HIGH))
    val intent=Intent(context,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val click=PendingIntent.getActivity(context,0,intent,PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val notification=NotificationCompat.Builder(context,PUSH_CHANNEL)
        .setSmallIcon(R.drawable.ic_tando_notification).setContentTitle("FBMN")
        .setContentText("Có cập nhật đơn hàng. Mở ứng dụng để xem thông báo.")
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setAutoCancel(true)
        .setPriority(NotificationCompat.PRIORITY_HIGH).setContentIntent(click).build()
    manager.notify(id,1,notification)
}

/** Admin retains its own FCM path. Shared Customer uses a separate installation
 * key and a generation-fenced Relay binding, never an Admin provider token. */
internal object PushState {
    private fun file(context: Context) = AtomicFile(File(context.noBackupFilesDir, "tando-push-v1"))
    private fun sessionExists(context: Context) = context.packageName == BuildConfig.FBMN_ADMIN_APPLICATION_ID &&
        File(context.noBackupFilesDir, "tando-auth-v1").isFile
    private fun write(context: Context, value: JSONObject) {
        val target = file(context)
        val out = target.startWrite()
        try {
            out.write(value.toString().toByteArray(Charsets.UTF_8))
            target.finishWrite(out)
        } catch (e: Exception) { target.failWrite(out); throw e }
    }
    private fun read(context: Context): JSONObject {
        return try {
            val bytes = file(context).readFully()
            require(bytes.size <= 65536)
            JSONObject(bytes.toString(Charsets.UTF_8))
        } catch (_: FileNotFoundException) {
            JSONObject().put("installationId",UUID.randomUUID().toString())
                .put("generation",UUID.randomUUID().toString()).put("userId",JSONObject.NULL)
                .put("seen",JSONArray()).also { write(context,it) }
        }
    }
    @Synchronized fun installation(context: Context): String = read(context).getString("installationId")
    @Synchronized fun registration(context: Context): Map<String,String>? {
        if (!sessionExists(context)) return null
        val value = read(context)
        return mapOf("installationId" to value.getString("installationId"),"generation" to value.getString("generation"))
    }
    // Serialize the recovery reset with display(), including the actual
    // notification post, not merely the Relay generation check.
    @Synchronized fun resetCustomerForRecovery(context: Context) {
        require(context.packageName == "vn.fbmn.order")
        CustomerRelayState.resetForRecovery(context)
    }
    @Synchronized fun invalidate(context: Context) {
        if(context.packageName=="vn.fbmn.order") { CustomerRelayState.invalidate(context); return }
        val state = read(context)
        state.put("generation",UUID.randomUUID().toString()).put("userId",JSONObject.NULL).put("seen",JSONArray())
        write(context,state)
        NotificationManagerCompat.from(context).cancelAll()
        if (FirebaseApp.getApps(context).isNotEmpty()) {
            try { FirebaseMessaging.getInstance().isAutoInitEnabled = false } catch (_: Exception) { }
        }
    }
    @Synchronized fun bind(context: Context,generation: String,userId: String): Boolean {
        val state = read(context)
        if (!sessionExists(context) || !opaqueId.matches(userId) || state.getString("generation") != generation) return false
        state.put("userId",userId)
        write(context,state)
        FirebaseMessaging.getInstance().isAutoInitEnabled = true
        return true
    }
    @Synchronized fun marker(context: Context): String? {
        if(context.packageName=="vn.fbmn.order") return CustomerRelayState.marker(context)
        if (!sessionExists(context)) return null
        val state = read(context)
        if (state.isNull("userId")) return null
        val seen = state.optJSONArray("seen") ?: return null
        return if (seen.length() == 0) null else seen.optString(seen.length()-1)
    }
    @Synchronized fun display(context: Context,data: Map<String,String>) {
        if(context.packageName=="vn.fbmn.order") {
            if(CustomerRelayState.receive(context,data)) {
                PushSignal.listener?.invoke()
                displayGeneric(context,"fbmn-customer-refresh")
            }
            return
        }
        if (!sessionExists(context)) return
        val channel = when (context.packageName) {
            BuildConfig.FBMN_ADMIN_APPLICATION_ID -> "ADMIN"
            else -> return
        }
        val id = data["notificationId"] ?: return
        val state = read(context)
        if (!opaqueId.matches(id) || data["channel"] != channel || state.isNull("userId") ||
            state.optString("userId") != data["recipientId"]) return
        val seen = state.optJSONArray("seen") ?: JSONArray()
        val ids = (0 until seen.length()).map { seen.optString(it) }
        if (ids.contains(id)) return
        state.put("seen",JSONArray((ids + id).takeLast(256)))
        write(context,state)
        PushSignal.listener?.invoke()
        displayGeneric(context,id)
    }
}
class TandoMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        try { PushState.display(this,message.data) } catch (_: Exception) { /* Never log payloads or challenge nonces. */ }
    }
    // Token rotation is reconciled by the authenticated shell on resume and
    // during periodic inbox refresh, never with a stale session here.
}
internal class PushBridge(private val activity: MainActivity, private val channel: MethodChannel) {
    private var permissionResult: MethodChannel.Result? = null
    private var active = true
    private val signal: () -> Unit = {
        activity.runOnUiThread { if (active) channel.invokeMethod("changed",null) }
    }
    private fun allowed(): Boolean = NotificationManagerCompat.from(activity).areNotificationsEnabled() &&
        (Build.VERSION.SDK_INT < 33 || activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
    private fun revision(call:MethodCall,key:String):Int {
        val raw=call.argument<Number>(key)
        require(raw is Int || raw is Long)
        val value=raw.toLong(); require(value in 0..Int.MAX_VALUE.toLong())
        return value.toInt()
    }
    fun bind() {
        PushSignal.listener = signal
        channel.setMethodCallHandler { call,result ->
            try {
                when(call.method) {
                    "customerPrepare" -> {
                        if(activity.packageName!="vn.fbmn.order" || !allowed() || FirebaseApp.getApps(activity).isEmpty()) result.success(null)
                        else {
                            val scope=call.argument<String>("scope") ?: error("Missing scope")
                            val user=call.argument<String>("userId") ?: error("Missing user")
                            val ticket=CustomerRelayState.begin(activity,scope,user)
                            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                                if(!active || !task.isSuccessful) result.success(null)
                                else try { result.success(CustomerRelayState.prepared(activity,ticket.first,ticket.second,task.result)) }
                                catch(_:Exception) { result.error("push_unavailable","Notification registration unavailable",null) }
                            }
                        }
                    }
                    "customerProof" -> result.success(CustomerRelayState.proof(activity,
                        call.argument<String>("generation") ?: error("Missing generation"),
                        call.argument<String>("endpoint") ?: error("Missing endpoint"),revision(call,"expectedRevision"),call.argument<String>("challengeId")))
                    "customerBind" -> result.success(allowed() && FirebaseApp.getApps(activity).isNotEmpty() && CustomerRelayState.bind(activity,
                        call.argument<String>("generation") ?: error("Missing generation"),revision(call,"bindingRevision")))
                    "customerCurrent" -> result.success(allowed() && CustomerRelayState.current(activity,
                        call.argument<String>("generation") ?: error("Missing generation"),revision(call,"bindingRevision")))
                    "customerRevoke" -> result.success(CustomerRelayState.takeRevoke(activity))
                    "installationId" -> result.success(PushState.installation(activity))
                    "marker" -> result.success(PushState.marker(activity))
                    "permission" -> {
                        if (allowed()) result.success(true)
                        else if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED && permissionResult == null) {
                            permissionResult = result
                            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS),PUSH_PERMISSION)
                        } else result.success(false)
                    }
                    "registration" -> {
                        val state = if (allowed() && FirebaseApp.getApps(activity).isNotEmpty()) PushState.registration(activity) else null
                        if (state == null) result.success(null)
                        else FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                            if (!active || !task.isSuccessful) result.success(null)
                            else result.success(state + ("token" to task.result))
                        }
                    }
                    "bind" -> {
                        val generation = call.argument<String>("generation")
                        val userId = call.argument<String>("userId")
                        result.success(allowed() && generation != null && userId != null &&
                            FirebaseApp.getApps(activity).isNotEmpty() && PushState.bind(activity,generation,userId))
                    }
                    else -> result.notImplemented()
                }
            } catch (_: Exception) { result.error("push_unavailable","Notification registration unavailable",null) }
        }
    }
    fun permissionsResult(code: Int) {
        if (code != PUSH_PERMISSION) return
        permissionResult?.success(allowed())
        permissionResult = null
    }
    fun unbind() {
        active = false
        if (PushSignal.listener === signal) PushSignal.listener = null
        permissionResult?.success(false)
        permissionResult = null
        channel.setMethodCallHandler(null)
    }
}
