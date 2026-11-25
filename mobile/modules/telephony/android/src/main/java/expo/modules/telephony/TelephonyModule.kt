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
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import androidx.annotation.RequiresApi
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Raw radio reading, kept exactly as the OS reports it. Null means "the OS has no value".
private data class Signal(val rsrp: Int?, val rsrq: Int?, val technology: String?)

// What we last sent to JS, without the timestamps. Used to skip events where nothing changed.
private data class Reading(val serviceState: String, val signal: Signal)

class TelephonyModule : Module() {
  // The callback object we hand to the OS while JS is listening. Null = not registered.
  private var callback: Any? = null

  // The most recent values from the OS. A callback only tells us ONE thing changed
  // (service state OR signal), but each event we send to JS carries both, so we remember the other.
  // The two arrive on their own schedules, so each keeps its own "when did the OS last tell us"
  // time (epoch milliseconds). JS and the backend can compare them to judge how fresh each value is.
  private var lastServiceState: String = "unavailable"
  private var lastSignal = Signal(null, null, null)
  private var serviceStateAt: Long = 0
  private var signalAt: Long = 0

  // The last values we actually sent. If a callback brings nothing new, we stay quiet.
  private var lastEmitted: Reading? = null

  override fun definition() = ModuleDefinition {
    Name("Telephony")

    // Declares the event name JS may subscribe to with addListener("onSignalChange", ...).
    Events("onSignalChange")

    // Read-only, one-off snapshot. Returns raw values only; JS and the backend decide what they mean.
    Function("getSnapshot") {
      readSnapshot()
    }

    // Expo calls these when JS adds its first listener / removes its last one.
    // So we only hold a registration with the OS while someone is actually listening.
    OnStartObserving("onSignalChange") { startListening() }
    OnStopObserving("onSignalChange") { stopListening() }

    // If the module is torn down (app reload), make sure the OS stops calling us.
    OnDestroy { stopListening() }
  }

  // ---------------------------------------------------------------------------------------------
  // Streaming (TelephonyCallback, Android 12 / API 31+)
  // ---------------------------------------------------------------------------------------------

  private fun startListening() {
    if (callback != null) return // already registered
    lastEmitted = null // a new listener should always get a first event, even if values match
    // TelephonyCallback does not exist before API 31. Do nothing; JS reads apiLevel from
    // getSnapshot() and falls back to NetInfo on older phones.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return

    val context = appContext.reactContext ?: return
    val telephony = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager ?: return

    if (context.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
      // Tell JS why there is nothing to stream, so it can ask for the permission and start again.
      setServiceState("permission_denied")
      emit()
      return
    }

    val cb = SignalCallback()
    try {
      // The "executor" decides which thread runs our callback methods. The main executor =
      // the main thread, which is also where sendEvent is happiest.
      telephony.registerTelephonyCallback(context.mainExecutor, cb)
      callback = cb
    } catch (e: SecurityException) {
      setServiceState("permission_denied")
      emit()
    }
  }

  private fun stopListening() {
    val cb = callback ?: return
    callback = null
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return

    val context = appContext.reactContext ?: return
    val telephony = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager ?: return
    telephony.unregisterTelephonyCallback(cb as TelephonyCallback)
  }

  // A TelephonyCallback is a base class. We also implement one "listener" interface for each kind
  // of change we care about; the OS only sends us the kinds we implement.
  // The OS calls these once right after registering, then again on every change.
  @RequiresApi(Build.VERSION_CODES.S)
  private inner class SignalCallback :
    TelephonyCallback(),
    TelephonyCallback.ServiceStateListener,
    TelephonyCallback.SignalStrengthsListener {

    override fun onServiceStateChanged(serviceState: ServiceState) {
      setServiceState(serviceStateName(serviceState.state))
      emit()
    }

    override fun onSignalStrengthsChanged(signalStrength: SignalStrength) {
      lastSignal = readSignal(signalStrength)
      signalAt = System.currentTimeMillis()
      emit()
    }
  }

  private fun setServiceState(name: String) {
    lastServiceState = name
    serviceStateAt = System.currentTimeMillis()
  }

  // Sends the current picture to JS, but only if the values differ from what we sent last.
  // (The OS also calls us for changes we do not expose, which would just repeat the same line.)
  // Same field names as getSnapshot, plus the two timestamps.
  private fun emit() {
    // Compare and send the cleaned-up signal, so a stale value hiding behind power_off /
    // out_of_service does not count as a change.
    val signal = visibleSignal(lastServiceState, lastSignal)
    val reading = Reading(lastServiceState, signal)
    if (reading == lastEmitted) return
    lastEmitted = reading

    sendEvent(
      "onSignalChange",
      mapOf(
        "serviceState" to lastServiceState,
        "rsrp" to signal.rsrp,
        "rsrq" to signal.rsrq,
        "technology" to signal.technology,
        "apiLevel" to Build.VERSION.SDK_INT,
        "serviceStateAt" to serviceStateAt,
        "signalAt" to signalAt
      )
    )
  }

  // ---------------------------------------------------------------------------------------------
  // One-off snapshot
  // ---------------------------------------------------------------------------------------------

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

  // Shared by the snapshot and the callback. The phone can report several signals at once
  // (e.g. LTE + 5G NR). Take the first one that has a real RSRP value and report it as-is.
  // cellSignalStrengths needs API 29, so callers must check that first.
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
