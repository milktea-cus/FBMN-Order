package vn.tando.tando

import android.content.Intent
import io.flutter.plugin.common.MethodChannel

/** The Admin APK has no customer QR scanner or routing channel. */
internal class CustomerRouteBridge(activity: MainActivity, private val channel: MethodChannel) {
    fun bind() = Unit
    fun receive(intent: Intent) = Unit
    fun unbind() = Unit
}
