package expo.modules.heartbeat

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

/**
 * Sends the check-ins while a trip is in progress, whether or not the app is open.
 *
 * A Service is an Android component with no screen. A *foreground* service shows a notification, and in
 * return Android keeps its process alive after the app is closed. It uses no JavaScript: the app may be
 * gone. All work runs on one background thread (`worker`), so nothing here happens twice at once.
 */
class HeartbeatService : Service() {
  private val thread = HandlerThread("heartbeat")
  private lateinit var worker: Handler
  private lateinit var wakeLock: PowerManager.WakeLock
  private var network: ConnectivityManager.NetworkCallback? = null
  private val tick = Runnable { runTick() }
  @Volatile private var latestStartId = 0
  @Volatile private var destroyed = false
  private var lastPollAt = 0L
  private var lastSentAt = 0L

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    thread.start()
    worker = Handler(thread.looper)
    // A Handler's clock stops while the CPU sleeps, so keep the CPU (not the screen) awake.
    val power = getSystemService(Context.POWER_SERVICE) as PowerManager
    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "heartbeat:service")
  }

  // Called for every start: from the app (sync, checkInNow), or by Android with a null intent after it
  // had to kill the process. START_STICKY is what asks Android to do that restart.
  @SuppressLint("WakelockTimeout")
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    latestStartId = startId
    if (!showInForeground()) {
      stopSelf()
      return START_NOT_STICKY
    }
    running = true
    if (!wakeLock.isHeld) wakeLock.acquire()
    watchNetwork()
    tickNow()
    return START_STICKY
  }

  override fun onDestroy() {
    destroyed = true
    running = false
    network?.let { (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(it) }
    worker.removeCallbacksAndMessages(null)
    thread.quitSafely()
    if (wakeLock.isHeld) wakeLock.release()
    super.onDestroy()
  }

  private fun tickNow() {
    worker.removeCallbacks(tick)
    worker.post(tick)
  }

  // When the connection returns, send what is waiting straight away.
  private fun watchNetwork() {
    if (network != null) return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(available: Network) = tickNow()
    }
    (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).registerDefaultNetworkCallback(callback)
    network = callback
  }

  // ---------- The loop ----------

  private fun runTick() {
    if (destroyed) return
    var next = RETRY_MS
    try {
      next = step() ?: return
    } catch (e: Exception) {
      Log.w(TAG, "Tick failed, trying again", e) // One bad tick must never end the heartbeat.
    }
    if (destroyed) return
    worker.removeCallbacks(tick)
    worker.postDelayed(tick, next)
  }

  // One round of work. Returns how long to wait for the next one, or null once the service is stopping.
  private fun step(): Long? {
    // Read before the work: if the app starts us again meanwhile, finish() must not stop that newer start.
    val startId = latestStartId
    var state = HeartbeatStore.read(this) ?: return finish(startId)

    if (waiting(state).isNotEmpty() && System.currentTimeMillis() - lastPollAt >= POLL_MS) {
      lastPollAt = System.currentTimeMillis()
      if (!refreshGroups(state, startId)) return null
      state = HeartbeatStore.read(this) ?: return finish(startId)
    }

    val now = System.currentTimeMillis()
    if (active(state).isEmpty()) {
      val expired = now - state.optLong("armedAt") > WAIT_LIMIT_MS
      if (waiting(state).isEmpty() || expired) return finish(startId)
    }

    val due = active(state).filter { millisUntilDue(it, now) <= 0 }.map { it.getString("id") }
    if (due.isNotEmpty()) {
      val body = DeviceSnapshot.read(this, LEAD_MS)
      val takenAt = System.currentTimeMillis()
      HeartbeatStore.update(this) { saved ->
        for (group in active(saved)) {
          if (group.getString("id") !in due) continue
          group.put("lastAt", takenAt)
          HeartbeatStore.enqueue(saved, group.getString("id"), body)
        }
      }
    }

    if (!flush(startId)) return null
    state = HeartbeatStore.read(this) ?: return finish(startId)
    showStatus(state)

    val after = System.currentTimeMillis()
    val waits = active(state).map { millisUntilDue(it, after) }.toMutableList()
    if (waiting(state).isNotEmpty()) waits += lastPollAt + POLL_MS - after
    if (HeartbeatStore.queue(state).isNotEmpty()) waits += RETRY_MS
    return (waits.minOrNull() ?: 0L).coerceIn(1_000L, 24 * 60 * 60_000L)
  }

  private fun active(state: JSONObject) = HeartbeatStore.groups(state).filter { it.getString("state") == "in_progress" }
  private fun waiting(state: JSONObject) = HeartbeatStore.groups(state).filter { it.getString("state") == "not_started" }

  // The server flags a member whose last check-in is older than the interval plus 30 seconds. Starting
  // LEAD_MS early leaves time to get a position. A lastAt in the future means the clock was changed.
  private fun millisUntilDue(group: JSONObject, now: Long): Long {
    val lastAt = group.optLong("lastAt")
    if (lastAt <= 0 || lastAt > now) return 0
    return lastAt + group.getInt("checkInMinutes") * 60_000L - LEAD_MS - now
  }

  // Sends the queue, oldest first. False once the service is stopping.
  private fun flush(startId: Int): Boolean {
    var refresh = false
    while (!destroyed) {
      val state = HeartbeatStore.read(this) ?: break
      val item = HeartbeatStore.queue(state).firstOrNull() ?: break
      val itemId = item.getString("id")
      val groupId = item.getString("groupId")
      // The phone's clock now. With observedAt it tells the server how old a queued check-in is.
      val body = item.getJSONObject("body").put("sentAt", System.currentTimeMillis())
      val reply = HeartbeatApi.call(state, "/groups/$groupId/check-in", body)
      if (reply == null) break
      when {
        reply.status in 200..299 && reply.body?.has("checkedInAt") == true -> {
          lastSentAt = System.currentTimeMillis()
          HeartbeatStore.update(this) { saved ->
            HeartbeatStore.dequeue(saved, itemId)
            // The leader may have changed the interval while this app was closed.
            HeartbeatStore.groups(saved).find { it.getString("id") == groupId }
              ?.put("checkInMinutes", reply.body.getInt("checkInMinutes"))
          }
        }
        reply.status == 401 -> return loggedOut(state, startId)
        // The server will never accept it: trip over, group deleted, or no longer a member.
        reply.status in listOf(400, 403, 404, 409) -> {
          HeartbeatStore.update(this) { HeartbeatStore.dequeue(it, itemId) }
          refresh = true
        }
        else -> break // Server trouble: keep it for later.
      }
    }
    if (!refresh || destroyed) return true
    val state = HeartbeatStore.read(this) ?: return true
    return refreshGroups(state, startId)
  }

  // Asks the server which trips are waiting, running or over. False once the service is stopping.
  private fun refreshGroups(state: JSONObject, startId: Int): Boolean {
    val reply = HeartbeatApi.call(state, "/groups") ?: return true
    if (reply.status == 401) return loggedOut(state, startId)
    val groups = reply.body?.optJSONArray("groups") ?: return true
    val token = state.getString("token")
    HeartbeatStore.update(this) { if (it.getString("token") == token) HeartbeatStore.replaceGroups(it, groups) }
    return true
  }

  private fun loggedOut(used: JSONObject, startId: Int): Boolean {
    // A newer login may have replaced the token while this request was on its way.
    if (HeartbeatStore.read(this)?.optString("token") != used.getString("token")) return true
    HeartbeatStore.clear(this)
    notifications().notify(LOGIN_NOTIFICATION, notification("Check-ins have stopped", "Open the app and log in again.", ongoing = false))
    finish(startId)
    return false
  }

  private fun finish(startId: Int): Long? {
    if (stopSelfResult(startId)) destroyed = true
    return null
  }

  // ---------- Notification ----------

  private fun notifications() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun granted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  // Android 14 refuses the location type if location is not allowed right now, so fall back to the
  // other type. False if Android refuses both (for example a restart it does not allow).
  private fun showInForeground(): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      notifications().createNotificationChannel(
        NotificationChannel(CHANNEL, "Trip check-ins", NotificationManager.IMPORTANCE_LOW))
    }
    val shown = notification("Trip check-ins are on", "Your group gets regular check-ins from this phone.", ongoing = true)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return tryForeground { startForeground(NOTIFICATION, shown) }
    val canLocate = granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION)
    if (canLocate && tryForeground {
        startForeground(NOTIFICATION, shown, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
      }) return true
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      return tryForeground { startForeground(NOTIFICATION, shown, ServiceInfo.FOREGROUND_SERVICE_TYPE_NONE) }
    }
    return tryForeground { startForeground(NOTIFICATION, shown, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) }
  }

  private fun tryForeground(start: () -> Unit): Boolean = try {
    start()
    true
  } catch (e: Exception) {
    Log.w(TAG, "Android refused the foreground service", e)
    false
  }

  private fun showStatus(state: JSONObject) {
    val pending = HeartbeatStore.queue(state).size
    val text = when {
      active(state).isEmpty() -> "Waiting for the leader to start the trip."
      pending > 0 -> "Not connected. $pending waiting to send."
      lastSentAt > 0 -> "Last sent at ${DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(lastSentAt))}."
      else -> "Your group gets regular check-ins from this phone."
    }
    if (!destroyed) notifications().notify(NOTIFICATION, notification("Trip check-ins are on", text, ongoing = true))
  }

  private fun notification(title: String, text: String, ongoing: Boolean): Notification {
    @Suppress("DEPRECATION")
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
    builder.setContentTitle(title).setContentText(text).setOngoing(ongoing).setOnlyAlertOnce(true)
      .setSmallIcon(android.R.drawable.ic_menu_mylocation)
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)).setAutoCancel(!ongoing)
    }
    // Show the notification at once. Android 12+ may otherwise delay it by 10 seconds.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    return builder.build()
  }

  // `companion object` holds what belongs to the class rather than to one running service.
  companion object {
    private const val TAG = "Heartbeat"
    private const val CHANNEL = "trip-check-ins"
    private const val NOTIFICATION = 4101
    private const val LOGIN_NOTIFICATION = 4102
    private const val LEAD_MS = 20_000L
    private const val RETRY_MS = 30_000L
    private const val POLL_MS = 60_000L
    // A trip that has not started is only waited for this long after the app was last open.
    private const val WAIT_LIMIT_MS = 12 * 60 * 60_000L

    @Volatile var running = false
      private set

    // The app must be on screen, or Android may refuse.
    fun start(context: Context): Boolean = try {
      context.startService(Intent(context, HeartbeatService::class.java)) != null
    } catch (e: Exception) {
      Log.w(TAG, "Could not start", e)
      false
    }
  }
}
