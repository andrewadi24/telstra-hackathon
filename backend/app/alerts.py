"""Push alerts when a member cannot be reached.

Every 15 seconds the server looks at each trip in progress. For a member with
the issue lost_connection or missed_check_in:

  1. straight away  -> "reminder": a push to that member, asking them to check in
  2. 2 minutes later -> "group": a push to everyone else in the group

Each alert is recorded in trip_alerts, so it is raised once. A check-in ends the
problem, and a later problem starts again from step 1. A late check-in that leaves
the member unreachable continues the same problem (carry_over).

push.py delivers the messages and retries the ones that fail, for as long as the
problem they report is still there (still_wanted).
"""
import threading

from . import push
from .status import MINUTE, trip_state, unreachable_since

CHECK_EVERY_SECONDS = 15
# Alert type -> how long the member must have been unreachable.
ALERT_DELAYS = {"reminder": 0, "group": 2 * MINUTE}
# Alert type -> its Android notification channel. The app creates both (mobile/src/push.js).
ALERT_CHANNELS = {"reminder": "check-in-reminders", "group": "group-alerts"}


def check_trips(database, now):
    """Raise the alerts that are due and deliver pushes. Returns the new ones as (group id, member phone, type)."""
    raised = []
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
                since = unreachable_since(group, member, now)
                for alert_type in due_alerts(q, group, member, since, now):
                    raised.append((group["id"], member["phone"], alert_type))
                    alert = (group["id"], member["phone"], alert_type, since)
                    for recipient, message in push_messages(group, member, alert_type, devices):
                        push.queue(q, alert, recipient, message, now)
    push.deliver(database, now, still_wanted)
    push.check_receipts(database, now)
    return raised


def due_alerts(q, group, member, since, now):
    """The alert types to raise for this member now. Each is recorded, so it is raised once.

    `since` is when the member became unreachable, or None if they can be reached.
    """
    if since is None:
        return []
    due = []
    for alert_type, delay in ALERT_DELAYS.items():
        if now < since + delay:
            continue
        recorded = q("""INSERT OR IGNORE INTO trip_alerts (group_id, phone, type, problem_since, sent_at)
                        VALUES (?,?,?,?,?)""", (group["id"], member["phone"], alert_type, since, now))
        if recorded.rowcount == 1:  # 0 means it was already raised for this problem.
            due.append(alert_type)
    return due


def still_wanted(q, push_row, now):
    """Whether a queued push should still be sent.

    The problem it reports must still be there, so nobody is told "can't be reached" about someone
    who is back. The device must still be logged in as a member of the group.
    """
    group = q("SELECT * FROM trip_groups WHERE id=?", (push_row["group_id"],)).fetchone()
    if not group or trip_state(group) != "in_progress":
        return False
    member = q("SELECT * FROM trip_members WHERE group_id=? AND phone=?",
               (push_row["group_id"], push_row["phone"])).fetchone()
    if not member or unreachable_since(group, member, now) != push_row["problem_since"]:
        return False
    return q("""SELECT 1 FROM hike_push_tokens t
                JOIN trip_members m ON m.phone = t.phone
                JOIN hike_sessions s ON s.token_hash = t.session
                WHERE t.token = ? AND t.phone = ? AND m.group_id = ? AND s.expires_at > ?""",
             (push_row["token"], push_row["recipient"], push_row["group_id"], now)).fetchone() is not None


def carry_over(q, group_id, phone, old_since, new_since):
    """The member is still unreachable, only since a later moment: it is the same problem.

    This happens when check-ins that were queued on the phone arrive late. Moving the records of the
    alerts already raised stops each late check-in from raising them all again, and keeps their
    undelivered pushes wanted.
    """
    for table in ("trip_alerts", "push_outbox"):
        q(f"UPDATE OR IGNORE {table} SET problem_since=? WHERE group_id=? AND phone=? AND problem_since=?",
          (new_since, group_id, phone, old_since))


def push_messages(group, member, alert_type, devices):
    """One push per device, as (recipient's phone, message). The reminder goes to the member, the group
    alert to everyone else.
    """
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
        (d["phone"], {"to": d["token"], "title": title, "body": body, "data": data, "sound": "default",
                      "priority": "high", "channelId": ALERT_CHANNELS[alert_type]})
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
