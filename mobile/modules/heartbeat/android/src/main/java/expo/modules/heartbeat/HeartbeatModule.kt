package expo.modules.heartbeat

import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

// The bridge between JavaScript and HeartbeatService.
class HeartbeatModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext).applicationContext

  override fun definition() = ModuleDefinition {
    Name("Heartbeat")

    Function("sync") { json: String ->
      HeartbeatStore.sync(context, JSONObject(json))
      HeartbeatService.start(context)
    }

    Function("stop") {
      HeartbeatStore.clear(context)
      context.stopService(Intent(context, HeartbeatService::class.java))
      Unit
    }

    Function("checkInNow") { groupId: String ->
      if (HeartbeatService.running) {
        HeartbeatStore.update(context) { state ->
          HeartbeatStore.groups(state).find { it.getString("id") == groupId }?.put("lastAt", 0L)
        }
        HeartbeatService.start(context)
      } else {
        false
      }
    }

    Function("getStatus") {
      val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      val location = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
      val notifications = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      mapOf(
        "running" to HeartbeatService.running,
        "batteryUnrestricted" to power.isIgnoringBatteryOptimizations(context.packageName),
        "locationServices" to (location.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
          location.isProviderEnabled(LocationManager.NETWORK_PROVIDER)),
        "notifications" to notifications.areNotificationsEnabled()
      )
    }

    // A system yes/no dialog. Some phones do not have it, so fall back to the list of all apps.
    Function("openBatterySettings") {
      @SuppressLint("BatteryLife")
      val ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${context.packageName}"))
      open(ask) || open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    }

    Function("openLocationSettings") {
      open(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
    }

    Function("openNotificationSettings") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        open(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
      } else {
        open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")))
      }
    }
  }

  private fun open(intent: Intent): Boolean = try {
    val activity = appContext.currentActivity
    if (activity != null) activity.startActivity(intent)
    else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    true
  } catch (e: Exception) {
    false
  }
}
