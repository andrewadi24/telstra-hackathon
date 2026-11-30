package expo.modules.heartbeat

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

// `body` is null when the reply was not a JSON object from our server.
internal class Reply(val status: Int, val body: JSONObject?)

internal object HeartbeatApi {
  private const val TIMEOUT_MS = 8_000

  // One blocking request. Returns null when offline, timed out, or answered by something that is not
  // our server: a Wi-Fi login page must never count as a delivered check-in.
  fun call(state: JSONObject, path: String, body: JSONObject? = null): Reply? {
    var connection: HttpURLConnection? = null
    return try {
      connection = URL("${state.getString("apiUrl")}/api$path").openConnection() as HttpURLConnection
      connection.connectTimeout = TIMEOUT_MS
      connection.readTimeout = TIMEOUT_MS
      connection.instanceFollowRedirects = false
      connection.setRequestProperty("Authorization", "Bearer ${state.getString("token")}")
      connection.setRequestProperty("Accept", "application/json")
      if (body != null) {
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body.toString().toByteArray()) }
      }
      val status = connection.responseCode
      val stream = if (status in 200..299) connection.inputStream else connection.errorStream
      val json = JSONObject(stream?.bufferedReader()?.use { it.readText() } ?: "")
      // Our own errors always carry "error".
      if (status in 200..299 || json.has("error")) Reply(status, json) else null
    } catch (e: Exception) {
      null
    } finally {
      connection?.disconnect()
    }
  }
}
