package vn.tando.tando

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import io.flutter.plugin.common.MethodChannel

/** One explicitly requested foreground fix; no background permission or tracking. */
class DeliveryLocation(private val activity: Activity, private val channel: MethodChannel) {
    private val handler = Handler(Looper.getMainLooper())
    private val manager = activity.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    private var pending: MethodChannel.Result? = null
    private var listener: LocationListener? = null
    private val timeout = Runnable { finish(null, "location_timeout") }

    fun bind() {
        channel.setMethodCallHandler { call, result ->
            if (call.method != "current") { result.notImplemented(); return@setMethodCallHandler }
            if (pending != null) { result.error("location_busy", null, null); return@setMethodCallHandler }
            pending = result
            try {
                if (!allowed()) {
                    activity.requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION), REQUEST)
                } else start()
            } catch (_: Exception) { finish(null, "location_unavailable") }
        }
    }

    private fun allowed() =
        activity.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
        activity.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    fun permissionsResult(code: Int) {
        if (code != REQUEST || pending == null) return
        if (allowed()) start() else finish(null, "permission_denied")
    }

    @Suppress("MissingPermission", "DEPRECATION")
    private fun start() {
        if (!allowed() || activity.isFinishing || activity.isDestroyed) {
            finish(null, "permission_denied")
            return
        }
        val callback = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                val age = SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos
                if (age in 0L..60_000_000_000L &&
                    location.latitude.isFinite() && location.longitude.isFinite() &&
                    location.latitude in -90.0..90.0 && location.longitude in -180.0..180.0) {
                    finish(location, null)
                }
            }
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
            override fun onProviderEnabled(provider: String) {}
            override fun onProviderDisabled(provider: String) {}
        }
        listener = callback
        var requested = false
        for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
            try {
                if (manager.isProviderEnabled(provider)) {
                    manager.requestLocationUpdates(provider, 0L, 0f, callback, Looper.getMainLooper())
                    requested = true
                }
            } catch (_: Exception) { /* other provider may still work */ }
        }
        if (!requested) finish(null, "location_unavailable")
        else handler.postDelayed(timeout, 25000L)
    }

    private fun finish(location: Location?, error: String?) {
        handler.removeCallbacks(timeout)
        listener?.let { try { manager.removeUpdates(it) } catch (_: Exception) {} }
        listener = null
        val result = pending ?: return
        pending = null
        if (location != null) result.success(mapOf("latitude" to location.latitude, "longitude" to location.longitude))
        else result.error(error ?: "location_unavailable", null, null)
    }

    fun cancel() = finish(null, "location_cancelled")
    fun unbind() { cancel(); channel.setMethodCallHandler(null) }

    companion object { private const val REQUEST = 7241 }
}
