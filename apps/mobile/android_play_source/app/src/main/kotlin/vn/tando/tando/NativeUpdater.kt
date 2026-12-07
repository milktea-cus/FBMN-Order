package vn.tando.tando

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import io.flutter.plugin.common.MethodChannel

// This is the entire Play-specific updater. No APK downloader, file provider,
// unknown-source settings, or installer is compiled into the Play variant.
internal class NativeUpdater(
    private val activity: MainActivity,
    private val channel: MethodChannel
) {
    fun bind() {
        channel.setMethodCallHandler { call, result ->
            if (call.method != "openStore" || activity.packageName != "vn.tando.order") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            try {
                try {
                    activity.startActivity(Intent(Intent.ACTION_VIEW,
                        Uri.parse("market://details?id=vn.tando.order")).setPackage("com.android.vending"))
                } catch (_: ActivityNotFoundException) {
                    activity.startActivity(Intent(Intent.ACTION_VIEW,
                        Uri.parse("https://play.google.com/store/apps/details?id=vn.tando.order")))
                }
                result.success(mapOf("status" to "opened"))
            } catch (_: Exception) {
                result.error("store_unavailable", "Không mở được CH Play.", null)
            }
        }
    }

    fun unbind() = channel.setMethodCallHandler(null)
}
