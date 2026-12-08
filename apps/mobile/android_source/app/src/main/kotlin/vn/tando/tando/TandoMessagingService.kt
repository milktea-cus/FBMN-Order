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
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.util.UUID

private const val PUSH_CHANNEL = "tando-orders-v1"
private const val PUSH_PERMISSION = 8120
private val opaqueId = Regex("^[A-Za-z0-9_-]{1,100}$")

private object PushSignal {
    @Volatile var listener: (() -> Unit)? = null
}

/** No session bearer or order/customer content is stored in push state.
 * A login-generation nonce fences late token registrations after logout. */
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
    @Synchronized fun invalidate(context: Context) {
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
        if (!sessionExists(context)) return null
        val state = read(context)
        if (state.isNull("userId")) return null
        val seen = state.optJSONArray("seen") ?: return null
        return if (seen.length() == 0) null else seen.optString(seen.length()-1)
    }
    @Synchronized fun display(context: Context,data: Map<String,String>) {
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
        // Persist only the already validated opaque deduplication ID; Flutter
        // gets a content-free signal, and can recover the marker after resume.
        state.put("seen",JSONArray((ids + id).takeLast(256)))
        write(context,state)
        PushSignal.listener?.invoke()
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(
            NotificationChannel(PUSH_CHANNEL,"Đơn hàng FBMN",NotificationManager.IMPORTANCE_HIGH))
        val intent = Intent(context,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val click = PendingIntent.getActivity(context,0,intent,PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(context,PUSH_CHANNEL)
            .setSmallIcon(R.drawable.ic_tando_notification).setContentTitle("FBMN")
            .setContentText("Có cập nhật đơn hàng. Mở ứng dụng để xem thông báo.")
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH).setContentIntent(click).build()
        // A retry replaces the same system notification instead of creating another.
        manager.notify(id,1,notification)
    }
}
class TandoMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        try { PushState.display(this,message.data) } catch (_: Exception) { /* never log payloads */ }
    }
    // Token rotation is reconciled by the authenticated shell on resume and
    // during its periodic inbox refresh, never with a stale session here.
}
internal class PushBridge(private val activity: MainActivity, private val channel: MethodChannel) {
    private var permissionResult: MethodChannel.Result? = null
    private var active = true
    private val signal: () -> Unit = {
        activity.runOnUiThread { if (active) channel.invokeMethod("changed",null) }
    }
    private fun allowed(): Boolean = NotificationManagerCompat.from(activity).areNotificationsEnabled() &&
        (Build.VERSION.SDK_INT < 33 || activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
    fun bind() {
        PushSignal.listener = signal
        channel.setMethodCallHandler { call,result ->
            try {
                when(call.method) {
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
