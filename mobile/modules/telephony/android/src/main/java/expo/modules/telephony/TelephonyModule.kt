package expo.modules.telephony

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.CellInfo
import android.telephony.CellSignalStrengthLte
import android.telephony.CellSignalStrengthNr
import android.telephony.ServiceState
import android.telephony.SignalStrength
import android.telephony.TelephonyManager
import androidx.annotation.RequiresApi
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Raw radio reading, kept exactly as the OS reports it. Null means "the OS has no value".
private data class Signal(val rsrp: Int?, val rsrq: Int?, val technology: String?)

class TelephonyModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Telephony")

    // Read-only, one-off snapshot. Returns raw values only; JS and the backend decide what they mean.
    // The app calls this each time it builds a check-in. There is no event stream: a phone with no
    // signal cannot tell the server anything anyway, and check-ins it could not send are queued.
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

      // signalStrength needs API 28 and cellSignalStrengths needs API 29.
      val rawSignal = if (apiLevel >= Build.VERSION_CODES.Q) readSignal(telephony.signalStrength) else Signal(null, null, null)
      val signal = visibleSignal(state, rawSignal)

      // Both were read just now, so both timestamps are "now".
      val now = System.currentTimeMillis()
      mapOf(
        "serviceState" to state,
        "rsrp" to signal.rsrp,
        "rsrq" to signal.rsrq,
        "technology" to signal.technology,
        "apiLevel" to apiLevel,
        "serviceStateAt" to now,
        "signalAt" to now
      )
    } catch (e: SecurityException) {
      snapshot(apiLevel, "permission_denied")
    }
  }

  // The phone can report several signals at once (e.g. LTE + 5G NR). Take the first one that has
  // a real RSRP value and report it as-is. cellSignalStrengths needs API 29, so callers must
  // check that first.
  @RequiresApi(Build.VERSION_CODES.Q)
  private fun readSignal(strength: SignalStrength?): Signal {
    for (s in strength?.cellSignalStrengths ?: emptyList()) {
      when (s) {
        is CellSignalStrengthLte -> if (s.rsrp != CellInfo.UNAVAILABLE) {
          return Signal(s.rsrp, s.rsrq.takeUnless { it == CellInfo.UNAVAILABLE }, "LTE")
        }
        is CellSignalStrengthNr -> if (s.ssRsrp != CellInfo.UNAVAILABLE) {
          return Signal(s.ssRsrp, s.ssRsrq.takeUnless { it == CellInfo.UNAVAILABLE }, "NR")
        }
      }
    }
    return Signal(null, null, null)
  }

  // The OS keeps reporting the last signal it saw after the radio has gone away, so with
  // power_off or out_of_service an RSRP would be a leftover, not a live reading. Report "no signal"
  // there. emergency_only is NOT cleared: the phone really is hearing another carrier's cell, and
  // that RSRP is useful evidence later.
  private fun visibleSignal(state: String, signal: Signal): Signal =
    if (state == "power_off" || state == "out_of_service") Signal(null, null, null) else signal

  // A snapshot where we could not read the radio at all: only the reason and the API level.
  private fun snapshot(apiLevel: Int, state: String): Map<String, Any?> {
    val now = System.currentTimeMillis()
    return mapOf(
      "serviceState" to state,
      "rsrp" to null,
      "rsrq" to null,
      "technology" to null,
      "apiLevel" to apiLevel,
      "serviceStateAt" to now,
      "signalAt" to now
    )
  }

  private fun serviceStateName(state: Int?): String = when (state) {
    ServiceState.STATE_IN_SERVICE -> "in_service"
    ServiceState.STATE_OUT_OF_SERVICE -> "out_of_service"
    ServiceState.STATE_EMERGENCY_ONLY -> "emergency_only"
    ServiceState.STATE_POWER_OFF -> "power_off"
    else -> "unavailable"
  }
}
