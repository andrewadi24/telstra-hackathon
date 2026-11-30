package expo.modules.heartbeat

import android.content.Context
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

// Everything the service must remember if Android kills and restarts its process: the login, the
// groups, and check-ins that have not been sent yet.
//
// It is one JSON file in noBackupFilesDir, which is private to this app and never copied to a cloud
// backup (it holds the login token). `object` means there is exactly one HeartbeatStore. Expo's thread
// and the service's thread both use it, so every function is @Synchronized: one caller at a time.
//
// Shape: { apiUrl, token, phone, armedAt, groups: [{ id, state, checkInMinutes, lastAt }],
//          queue: [{ id, groupId, body }] }
internal object HeartbeatStore {
  // The server only keeps the latest values, so dropping the oldest of a very long queue loses nothing.
  private const val MAX_QUEUE = 200

  private fun file(context: Context) = AtomicFile(File(context.noBackupFilesDir, "heartbeat.json"))

  @Synchronized
  fun read(context: Context): JSONObject? = try {
    JSONObject(String(file(context).readFully()))
  } catch (e: Exception) {
    null // No file (not logged in, or stopped), or an unreadable one.
  }

  private fun write(context: Context, state: JSONObject) {
    val file = file(context)
    val out = file.startWrite()
    try {
      out.write(state.toString().toByteArray())
      file.finishWrite(out)
    } catch (e: Exception) {
      file.failWrite(out)
      throw e
    }
  }

  @Synchronized
  fun clear(context: Context) = file(context).delete()

  // Read, change, write as one step. Does nothing after clear(), so a late reply cannot undo a logout.
  @Synchronized
  fun update(context: Context, change: (JSONObject) -> Unit) {
    val state = read(context) ?: return
    change(state)
    write(context, state)
  }

  // The app's latest view. Keeps the queue and last check-in times, unless another account logged in.
  @Synchronized
  fun sync(context: Context, config: JSONObject) {
    val old = read(context)?.takeIf {
      it.optString("phone") == config.getString("phone") && it.optString("apiUrl") == config.getString("apiUrl")
    }
    val state = JSONObject()
      .put("apiUrl", config.getString("apiUrl"))
      .put("token", config.getString("token"))
      .put("phone", config.getString("phone"))
      .put("armedAt", System.currentTimeMillis())
      .put("groups", old?.optJSONArray("groups") ?: JSONArray())
      .put("queue", old?.optJSONArray("queue") ?: JSONArray())
    replaceGroups(state, config.getJSONArray("groups"))
    write(context, state)
  }

  fun replaceGroups(state: JSONObject, incoming: JSONArray) {
    val lastAt = groups(state).associate { it.getString("id") to it.optLong("lastAt") }
    val kept = JSONArray()
    val ids = mutableSetOf<String>()
    for (group in incoming.objects()) {
      if (group.optString("state") == "ended") continue
      val id = group.getString("id")
      ids += id
      kept.put(JSONObject().put("id", id).put("state", group.optString("state"))
        .put("checkInMinutes", group.getInt("checkInMinutes")).put("lastAt", lastAt[id] ?: 0L))
    }
    state.put("groups", kept)
    state.put("queue", JSONArray(queue(state).filter { it.getString("groupId") in ids }))
  }

  fun enqueue(state: JSONObject, groupId: String, body: JSONObject) {
    val item = JSONObject().put("id", UUID.randomUUID().toString()).put("groupId", groupId).put("body", body)
    state.put("queue", JSONArray((queue(state) + item).takeLast(MAX_QUEUE)))
  }

  fun dequeue(state: JSONObject, itemId: String) {
    state.put("queue", JSONArray(queue(state).filter { it.getString("id") != itemId }))
  }

  fun groups(state: JSONObject) = state.getJSONArray("groups").objects()
  fun queue(state: JSONObject) = state.getJSONArray("queue").objects()

  private fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }
}
