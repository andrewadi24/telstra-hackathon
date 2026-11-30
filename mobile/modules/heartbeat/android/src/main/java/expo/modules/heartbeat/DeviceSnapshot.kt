package expo.modules.heartbeat

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import expo.modules.telephony.TelephonyReader
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

// Builds the body of POST /groups/{id}/check-in, with the same fields as queueCheckIn in tripClient.js.
internal object DeviceSnapshot {
  private const val FRESH_MS = 2 * 60_000L
  private const val GOOD_ACCURACY_M = 50f

  // Blocks for up to locationWaitMs while waiting for a position.
  fun read(context: Context, locationWaitMs: Long): JSONObject {
    val body = JSONObject()
    val position = location(context, locationWaitMs)
    if (position != null) {
      val fix = JSONObject().put("latitude", position.latitude).put("longitude", position.longitude)
        .put("observedAt", fixedAt(position))
      if (position.hasAccuracy()) fix.put("accuracy", position.accuracy.toDouble())
      body.put("location", fix)
    }

    // Battery is a "sticky" broadcast: registering with no receiver returns the latest one straight away.
    val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
    val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
    if (level >= 0 && scale > 0) body.put("battery", level * 100 / scale)
    when (battery?.getIntExtra(BatteryManager.EXTRA_STATUS, -1)) {
      BatteryManager.BATTERY_STATUS_CHARGING, BatteryManager.BATTERY_STATUS_FULL -> body.put("charging", true)
      BatteryManager.BATTERY_STATUS_DISCHARGING, BatteryManager.BATTERY_STATUS_NOT_CHARGING -> body.put("charging", false)
    }
    val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    body.put("lowPowerMode", power.isPowerSaveMode)

    val manager = context.getSystemService(ConnectivityManager::class.java)
    val network = manager.activeNetwork?.let { manager.getNetworkCapabilities(it) }
    if (network?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true) {
      body.put("wifi", JSONObject().put("strength", wifiStrength(context, network) ?: JSONObject.NULL))
    } else if (network?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) != true) {
      body.put("signal", "none")
    }
    body.put("telephony", JSONObject(TelephonyReader.read(context)))
    // When this sample was taken. It may be sent much later, so the server needs to know.
    body.put("observedAt", System.currentTimeMillis())
    return body
  }

  @Suppress("DEPRECATION") // Use the same 100 levels as NetInfo and support Android before API 31.
  private fun wifiStrength(context: Context, network: NetworkCapabilities): Int? {
    val rssi = try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        (network.transportInfo as? WifiInfo)?.rssi?.takeIf { it in -126..-1 } ?: network.signalStrength
      } else {
        context.applicationContext.getSystemService(WifiManager::class.java)?.connectionInfo?.rssi
      }
    } catch (_: SecurityException) {
      null
    }
    return rssi?.takeIf { it in -126..-1 }?.let { WifiManager.calculateSignalLevel(it, 100) }
  }

  fun hasLocationPermission(context: Context) =
    listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
      .any { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

  // elapsedRealtimeNanos counts from boot and cannot be changed, so it gives a fix's true age.
  private fun ageNanos(fix: Location) = SystemClock.elapsedRealtimeNanos() - fix.elapsedRealtimeNanos

  private fun isFresh(fix: Location) = ageNanos(fix) < FRESH_MS * 1_000_000

  // When the fix was made, on the phone's clock (the one observedAt and sentAt use). Location.time is
  // not used: it can come from the satellites' clock, which need not agree with the phone's.
  private fun fixedAt(fix: Location) = System.currentTimeMillis() - ageNanos(fix) / 1_000_000

  // Listens to every provider and returns the first accurate fix, else the best one heard before the
  // time ran out, else a recent last-known one. The listeners are removed, so GPS is off in between.
  @SuppressLint("MissingPermission") // Checked on the first line.
  private fun location(context: Context, waitMs: Long): Location? {
    if (!hasLocationPermission(context)) return null
    val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    val done = CountDownLatch(1)
    val lock = Any()
    var best: Location? = null
    // Not a lambda: before Android 11 the other three methods are also called.
    val listener = object : LocationListener {
      override fun onLocationChanged(fix: Location) {
        synchronized(lock) {
          val current = best
          if (isFresh(fix) && (current == null || fix.accuracy < current.accuracy)) best = fix
        }
        if (isFresh(fix) && fix.hasAccuracy() && fix.accuracy <= GOOD_ACCURACY_M) done.countDown()
      }
      override fun onProviderEnabled(provider: String) {}
      override fun onProviderDisabled(provider: String) {}
      @Deprecated("Called before Android 10")
      override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    }
    try {
      val providers = manager.getProviders(true).filter { it != LocationManager.PASSIVE_PROVIDER }
      if (providers.isEmpty()) return null // Location is switched off.
      for (provider in providers) {
        try {
          manager.requestLocationUpdates(provider, 0L, 0f, listener, Looper.getMainLooper())
        } catch (e: Exception) {
          // This provider is not allowed (for example GPS with approximate location only).
        }
      }
      done.await(waitMs, TimeUnit.MILLISECONDS)
      synchronized(lock) { best }?.let { return it }
      return providers
        .mapNotNull { try { manager.getLastKnownLocation(it) } catch (e: Exception) { null } }
        .filter { isFresh(it) }
        .maxByOrNull { it.elapsedRealtimeNanos }
    } catch (e: Exception) {
      return null // A check-in without a position is better than none.
    } finally {
      manager.removeUpdates(listener)
    }
  }
}
