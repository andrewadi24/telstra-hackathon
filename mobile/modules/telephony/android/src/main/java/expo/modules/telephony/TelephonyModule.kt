package expo.modules.telephony

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.CellInfo
import android.telephony.CellSignalStrengthLte
import android.telephony.CellSignalStrengthNr
import android.telephony.ServiceState
import android.telephony.TelephonyManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TelephonyModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Telephony")

    // Read-only, one-off snapshot. Returns raw values only; JS and the backend decide what they mean.
    Function("getSnapshot") {
      readSnapshot()
    }
  }

  // Builds the snapshot map. `Map<String, Any?>` means "string keys, values of any type, null allowed".
  // That becomes a plain JS object, and Kotlin null becomes JS null.
  private fun readSnapshot(): Map<String, Any?> {
    val apiLevel = Build.VERSION.SDK_INT

    // reactContext is nullable (Context?) because the app may not be fully started yet.
    val context = appContext.reactContext
      ?: return snapshot(apiLevel, "unavailable")

    // Ask the OS for its telephony service. `as?` is a safe cast: null if it is not a TelephonyManager.
    val telephony = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
      ?: return snapshot(apiLevel, "unavailable") // e.g. a device with no telephony hardware

    // READ_PHONE_STATE is a runtime permission. Without it Android throws SecurityException.
    if (context.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
      return snapshot(apiLevel, "permission_denied")
    }

    return try {
      val state = if (apiLevel >= Build.VERSION_CODES.O) {
        serviceStateName(telephony.serviceState?.state)
      } else {
        "unavailable"
      }

      var rsrp: Int? = null
      var rsrq: Int? = null
      var technology: String? = null

      // cellSignalStrengths needs API 29. The phone can report several (e.g. LTE + 5G NR at once).
      // Take the first one that has a real RSRP value and report it as-is.
      if (apiLevel >= Build.VERSION_CODES.Q) {
        val strengths = telephony.signalStrength?.cellSignalStrengths ?: emptyList()
        for (s in strengths) {
          when (s) {
            is CellSignalStrengthLte -> if (s.rsrp != CellInfo.UNAVAILABLE) {
              rsrp = s.rsrp
              rsrq = s.rsrq.takeUnless { it == CellInfo.UNAVAILABLE }
              technology = "LTE"
            }
            is CellSignalStrengthNr -> if (s.ssRsrp != CellInfo.UNAVAILABLE) {
              rsrp = s.ssRsrp
              rsrq = s.ssRsrq.takeUnless { it == CellInfo.UNAVAILABLE }
              technology = "NR"
            }
          }
          if (technology != null) break
        }
      }

      mapOf(
        "serviceState" to state,
        "rsrp" to rsrp,
        "rsrq" to rsrq,
        "technology" to technology,
        "apiLevel" to apiLevel
      )
    } catch (e: SecurityException) {
      snapshot(apiLevel, "permission_denied")
    }
  }

  // A snapshot where we could not read the radio at all: only the reason and the API level.
  private fun snapshot(apiLevel: Int, state: String): Map<String, Any?> = mapOf(
    "serviceState" to state,
    "rsrp" to null,
    "rsrq" to null,
    "technology" to null,
    "apiLevel" to apiLevel
  )

  private fun serviceStateName(state: Int?): String = when (state) {
    ServiceState.STATE_IN_SERVICE -> "in_service"
    ServiceState.STATE_OUT_OF_SERVICE -> "out_of_service"
    ServiceState.STATE_EMERGENCY_ONLY -> "emergency_only"
    ServiceState.STATE_POWER_OFF -> "power_off"
    else -> "unknown"
  }
}
