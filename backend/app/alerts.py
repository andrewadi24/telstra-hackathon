"""Push alerts when a member cannot be reached.

Every 15 seconds the server looks at each trip in progress. For a member with
the issue lost_connection or missed_check_in:

  1. straight away  -> "reminder": a push to that member, asking them to check in
  2. 2 minutes later -> "group": a push to everyone else in the group

Each alert is recorded in trip_alerts, so it is sent once. A check-in ends the
problem, and a later problem starts again from step 1. A late check-in that leaves
the member unreachable continues the same problem (carry_over).
"""
import threading

from . import push
from .status import MINUTE, unreachable_since

CHECK_EVERY_SECONDS = 15
# Alert type -> how long the member must have been unreachable.
ALERT_DELAYS = {"reminder": 0, "group": 2 * MINUTE}
# Alert type -> its Android notification channel. The app creates both (mobile/src/push.js).
ALERT_CHANNELS = {"reminder": "check-in-reminders", "group": "group-alerts"}


def check_trips(database, now):
    """Send the alerts that are due. Returns them as (group id, member phone, type)."""
    sent, messages = [], []
    with database.transaction() as q:
        groups = q("SELECT * FROM trip_groups WHERE started_at IS NOT NULL AND ended_at IS NULL").fetchall()
        for group in groups:
            members = q("""SELECT m.*, u.name FROM trip_members m
                           JOIN hike_users u ON u.phone = m.phone
                           WHERE m.group_id = ?""", (group["id"],)).fetchall()
            # Only devices whose login is still valid get alerts.
            devices = q("""SELECT t.token, t.phone FROM hike_push_tokens t
                           JOIN trip_members m ON m.phone = t.phone
                           JOIN hike_sessions s ON s.token_hash = t.session
                           WHERE m.group_id = ? AND s.expires_at > ?""", (group["id"], now)).fetchall()
            for member in members:
                for alert_type in due_alerts(q, group, member, now):
                    sent.append((group["id"], member["phone"], alert_type))
                    messages += push_messages(group, member, alert_type, devices)
    if messages:
        push.send(database, messages)
    return sent


def due_alerts(q, group, member, now):
    """The alert types to send for this member now. Each is recorded, so it is sent once."""
    since = unreachable_since(group, member, now)
    if since is None:
        return []
    due = []
    for alert_type, delay in ALERT_DELAYS.items():
        if now < since + delay:
            continue
        recorded = q("""INSERT OR IGNORE INTO trip_alerts (group_id, phone, type, problem_since, sent_at)
                        VALUES (?,?,?,?,?)""", (group["id"], member["phone"], alert_type, since, now))
        if recorded.rowcount == 1:  # 0 means it was already sent for this problem.
            due.append(alert_type)
    return due


def carry_over(q, group_id, phone, old_since, new_since):
    """The member is still unreachable, only since a later moment: it is the same problem.

    This happens when check-ins that were queued on the phone arrive late. Moving the records of the
    alerts already sent stops each late check-in from sending them all again.
    """
    q("UPDATE OR IGNORE trip_alerts SET problem_since=? WHERE group_id=? AND phone=? AND problem_since=?",
      (new_since, group_id, phone, old_since))


def push_messages(group, member, alert_type, devices):
    """One push per device: the reminder goes to the member, the group alert to everyone else."""
    if alert_type == "reminder":
        title = "Please check in"
        body = f"{group['name']}: your group hasn't heard from you."
        recipients = [d for d in devices if d["phone"] == member["phone"]]
    else:
        title = f"{member['name']} can't be reached"
        body = f"{group['name']}: open the trip to see their last location."
        recipients = [d for d in devices if d["phone"] != member["phone"]]
    data = {"groupId": group["id"], "phone": member["phone"], "type": alert_type}
    return [
        {"to": d["token"], "title": title, "body": body, "data": data, "sound": "default", "priority": "high",
         "channelId": ALERT_CHANNELS[alert_type]}
        for d in recipients
    ]


def start_timer(app):
    """Run check_trips in the background for as long as the server is up."""
    database, clock = app.extensions["db"], app.config["CLOCK"]

    def loop():
        pause = threading.Event()
        while not pause.wait(CHECK_EVERY_SECONDS):
            try:
                check_trips(database, clock())
            except Exception:
                app.logger.exception("Could not check trips for alerts")

    threading.Thread(target=loop, name="trip-alerts", daemon=True).start()
