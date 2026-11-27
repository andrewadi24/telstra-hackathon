"""Push alerts when a member cannot be reached.

Every 15 seconds the server looks at each trip in progress. For a member with
the issue lost_connection or missed_check_in:

  1. straight away  -> "reminder": a push to that member, asking them to check in
  2. 2 minutes later -> "group": a push to everyone else in the group

Separately, after a check-in is 30 minutes overdue, alert the member's saved
emergency contact on their registered devices. A network event alone does not
start this clock. A contact with no eligible device is skipped for this incident.

Each alert is recorded in trip_alerts, so it is raised once. A check-in ends the
problem, and a later problem starts again from step 1. A late check-in that leaves
the member unreachable continues the same problem (carry_over).

push.py delivers the messages and retries the ones that fail, for as long as the
problem they report is still there (still_wanted).

A server that was down could not receive check-ins, so on starting it gives the
members affected a little longer before counting them as missed (excuse_downtime).
"""
import threading

from . import push
from .status import MINUTE, check_in_deadline, trip_state, unreachable_since

CHECK_EVERY_SECONDS = 15
# Time after the server starts for phones to send what they queued. The Android app retries every 30 s.
STARTUP_GRACE = 2 * MINUTE
LAST_RUN = "alerts_last_run"  # server_state key: when check_trips last ran, so the server was up.
# Alert type -> how long the member must have been unreachable.
ALERT_DELAYS = {"reminder": 0, "group": 2 * MINUTE}
EMERGENCY_CONTACT = "emergency_contact"
EMERGENCY_CONTACT_DELAY = 30 * MINUTE
# Alert type -> its Android notification channel. The app creates both (mobile/src/push.js).
ALERT_CHANNELS = {"reminder": "check-in-reminders", "group": "group-alerts"}


def check_trips(database, now):
    """Raise the alerts that are due and deliver pushes. Returns the new ones as (group id, member phone, type)."""
    raised = []
    with database.transaction() as q:
        q("""INSERT INTO server_state (key, value) VALUES (?,?)
             ON CONFLICT (key) DO UPDATE SET value=excluded.value""", (LAST_RUN, now))
        for group in running_trips(q):
            members = q("""SELECT m.*, u.name, u.emergency_phone FROM trip_members m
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
                if queue_emergency_contact(q, group, member, now):
                    raised.append((group["id"], member["phone"], EMERGENCY_CONTACT))
    push.deliver(database, now, still_wanted)
    push.check_receipts(database, now)
    return raised


def excuse_downtime(database, now):
    """Called when the server starts: nobody is blamed for check-ins it could not receive.

    A member whose check-in fell due while the server was down, or falls due in the first
    STARTUP_GRACE after this start, gets until the end of that grace. Someone already overdue when
    the server was last up is still alerted at once, and so is a report from Telstra. A silence is
    excused only once, so repeated restarts cannot hold its alert back for ever. A check-in that is
    on time ends the excuse (groups.check_in). Returns how many members were excused.
    """
    quiet_until = now + STARTUP_GRACE
    excused = 0
    with database.transaction() as q:
        last_run = q("SELECT value FROM server_state WHERE key=?", (LAST_RUN,)).fetchone()
        down_from = last_run["value"] if last_run else now
        for group in running_trips(q):
            members = q("SELECT * FROM trip_members WHERE group_id=? AND excused_until IS NULL",
                        (group["id"],)).fetchall()
            for member in members:
                if down_from <= check_in_deadline(group, member) < quiet_until:
                    q("UPDATE trip_members SET excused_until=?, first_missed_at=NULL WHERE group_id=? AND phone=?",
                      (quiet_until, group["id"], member["phone"]))
                    excused += 1
    return excused


def running_trips(q):
    return q("SELECT * FROM trip_groups WHERE started_at IS NOT NULL AND ended_at IS NULL").fetchall()


def record_alert(q, alert, now):
    recorded = q("""INSERT OR IGNORE INTO trip_alerts (group_id, phone, type, problem_since, sent_at)
                    VALUES (?,?,?,?,?)""", (*alert, now))
    return recorded.rowcount == 1


def due_alerts(q, group, member, since, now):
    """The reminder and group alerts due for this member. Each is recorded once.

    `since` is when the member became unreachable, or None if they can be reached.
    """
    if since is None:
        return []
    due = []
    for alert_type, delay in ALERT_DELAYS.items():
        if now < since + delay:
            continue
        if record_alert(q, (group["id"], member["phone"], alert_type, since), now):
            due.append(alert_type)
    return due


def first_missed_deadline(group, member, now):
    deadline = check_in_deadline(group, member)
    if now <= deadline:
        return None
    # Usually the current deadline suffices. A late check-in can move it while
    # the member is still overdue, in which case keep the original deadline.
    return deadline if member["first_missed_at"] is None else member["first_missed_at"]


def preserve_missed_deadline(q, group, member, previous_deadline, now):
    """Carry the first miss across a deadline change only while still overdue."""
    deadline = check_in_deadline(group, member)
    first = previous_deadline if now > deadline and previous_deadline != deadline else None
    if first != member["first_missed_at"]:
        q("UPDATE trip_members SET first_missed_at=? WHERE group_id=? AND phone=?",
          (first, group["id"], member["phone"]))


def contact_tokens(q, phone, now):
    rows = q("""SELECT t.token FROM hike_push_tokens t
                JOIN hike_users u ON u.phone=t.phone
                JOIN hike_sessions s ON s.token_hash=t.session AND s.phone=t.phone
                WHERE t.phone=? AND s.expires_at>?""", (phone, now))
    return [row["token"] for row in rows]


def queue_emergency_contact(q, group, member, now):
    since = first_missed_deadline(group, member, now)
    if since is None or now < since + EMERGENCY_CONTACT_DELAY:
        return False
    alert = (group["id"], member["phone"], EMERGENCY_CONTACT, since)
    # Decide once even when there is no device. A later registration must not
    # send an old alert to a newly added contact.
    if not record_alert(q, alert, now) or not member["emergency_phone"]:
        return False
    tokens = contact_tokens(q, member["emergency_phone"], now)
    for token in tokens:
        # Use the existing Android channel. A groupId would open a member-only trip on tap.
        message = {"to": token, "title": "Missed hiking check-in",
                   "body": f"{member['name']} is overdue for a hiking check-in. Please try to reach them.",
                   "data": {"type": EMERGENCY_CONTACT}, "sound": "default",
                   "priority": "high", "channelId": ALERT_CHANNELS["group"]}
        push.queue(q, alert, member["emergency_phone"], message, now)
    return bool(tokens)


def still_wanted(q, push_row, now):
    """Whether a queued push should still be sent.

    The problem it reports must still be there, so nobody is told "can't be reached" about someone
    who is back. The device must still belong to an eligible, logged-in recipient.
    """
    group = q("SELECT * FROM trip_groups WHERE id=?", (push_row["group_id"],)).fetchone()
    if not group or trip_state(group) != "in_progress":
        return False
    member = q("""SELECT m.*, u.emergency_phone FROM trip_members m
                  JOIN hike_users u ON u.phone=m.phone WHERE m.group_id=? AND m.phone=?""",
               (push_row["group_id"], push_row["phone"])).fetchone()
    if not member:
        return False
    if push_row["type"] == EMERGENCY_CONTACT:
        return (first_missed_deadline(group, member, now) == push_row["problem_since"]
                and member["emergency_phone"] == push_row["recipient"]
                and push_row["token"] in contact_tokens(q, push_row["recipient"], now))
    if unreachable_since(group, member, now) != push_row["problem_since"]:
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
    undelivered pushes wanted. Emergency-contact rows use the independent first missed deadline.
    """
    for table in ("trip_alerts", "push_outbox"):
        q(f"""UPDATE OR IGNORE {table} SET problem_since=?
              WHERE group_id=? AND phone=? AND problem_since=? AND type!=?""",
          (new_since, group_id, phone, old_since, EMERGENCY_CONTACT))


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
    excused = excuse_downtime(database, clock())  # Before the first request and the first check.
    if excused:
        app.logger.warning("Giving %d members longer to check in after a restart", excused)

    def loop():
        pause = threading.Event()
        while not pause.wait(CHECK_EVERY_SECONDS):
            try:
                check_trips(database, clock())
            except Exception:
                app.logger.exception("Could not check trips for alerts")

    threading.Thread(target=loop, name="trip-alerts", daemon=True).start()