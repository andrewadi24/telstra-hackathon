package expo.modules.telephony

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TelephonyModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Telephony")

    // Read-only, one-off snapshot. Returns raw values only; JS and the backend decide what they mean.
    // There is no event stream: a phone with no signal cannot tell the server anything anyway, and
    // check-ins it could not send are queued.
    Function("getSnapshot") {
      // reactContext is nullable because the app may not be fully started yet.
      appContext.reactContext?.let { TelephonyReader.read(it) } ?: TelephonyReader.unavailable()
    }
  }
}
