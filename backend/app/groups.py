"""Groups (a group is one trip): create, join, the trip screen, check-ins, start, end, leave.

Every route needs a logged-in user. The rules for a member's status are in status.py.
"""
import json
import math
import secrets
import uuid

from flask import Blueprint, g, jsonify
from werkzeug.exceptions import BadRequest, Conflict, Forbidden, NotFound

from .alerts import carry_over, first_missed_deadline, preserve_missed_deadline
from .authentication import json_body, login_required, normalize_phone
from .db import db, now_ms
from .status import (MINUTE, UNAVAILABLE, check_in_due, signal_tier, status_and_issues, trip_state,
                     unreachable_since)

groups = Blueprint("groups", __name__)

SIGNALS = ("good", "fair", "weak", "none", UNAVAILABLE)
SERVICE_STATES = ("in_service", "out_of_service", "emergency_only", "power_off",
                  "unavailable", "permission_denied")
TELEPHONY_FIELDS = ("serviceState", "rsrp", "rsrq", "technology", "apiLevel", "serviceStateAt", "signalAt")


# ---------- Helpers ----------

def get_group(q, group_id):
    group = q("SELECT * FROM trip_groups WHERE id=?", (group_id,)).fetchone()
    if not group:
        raise NotFound("Unknown group.")
    return group


def get_member(q, group_id, phone):
    return q("SELECT * FROM trip_members WHERE group_id=? AND phone=?", (group_id, phone)).fetchone()


def require_member(q, group, phone):
    member = get_member(q, group["id"], phone)
    if not member:
        raise Forbidden("Join this group first.")
    return member


def require_leader(group, phone, action):
    if phone != group["leader_phone"]:
        raise Forbidden(f"Only the group leader can {action}.")


def group_json(group):
    return {"id": group["id"], "name": group["name"], "joinCode": group["join_code"],
            "leaderPhone": group["leader_phone"], "state": trip_state(group),
            "checkInMinutes": group["check_in_minutes"], "startedAt": group["started_at"]}


def in_range(value, low, high):
    return type(value) in (int, float) and math.isfinite(value) and low <= value <= high


def clean_time(value):
    """A time on the phone's clock in Unix ms, or None if it is missing or malformed."""
    return round(value) if in_range(value, 0, 10 ** 14) else None


def server_time(phone_time, sent_at, now):
    """When something the phone recorded happened, on the server's clock. Never later than `now`.

    A phone's clock can be wrong. `sent_at` is that same clock read at the moment of sending, so
    sent_at - phone_time is how old the record is, however wrong the clock. Without sent_at the
    phone's time is taken as it is. Without a time at all (older builds) it is taken to be now.
    """
    if phone_time is None:
        return now
    age = (now if sent_at is None else sent_at) - phone_time
    return now - max(0, age)


def clean_telephony(value):
    """The phone's raw radio reading, or None if it is missing or malformed.

    A bad reading is dropped instead of refused: the app sends its queued check-ins in order and
    stops at the first refusal, so one odd value must never hold back a hiker's check-ins.
    Unknown keys are dropped and missing ones become None.
    """
    if not isinstance(value, dict):
        return None
    if value.get("serviceState") == "unknown":  # Sent by older builds. "unavailable" is the one name now.
        value = {**value, "serviceState": "unavailable"}
    if value.get("serviceState") not in SERVICE_STATES:
        return None
    rsrp, rsrq = value.get("rsrp"), value.get("rsrq")
    if (rsrp is not None and not in_range(rsrp, -200, 0)) or (rsrq is not None and not in_range(rsrq, -50, 30)):
        return None
    if value.get("technology") not in (None, "LTE", "NR"):
        return None
    for field in ("apiLevel", "serviceStateAt", "signalAt"):
        entry = value.get(field)
        if entry is not None and (type(entry) is not int or entry < 0):
            return None
    return {field: value.get(field) for field in TELEPHONY_FIELDS}


def clean_flag(value):
    """True or False as sent, stored as 1 or 0. Anything else is None (not reported)."""
    return int(value) if type(value) is bool else None


def flag_json(value):
    return None if value is None else bool(value)


def member_json(group, member, now):
    status, issues = status_and_issues(group, member, now)
    location = None
    if member["latitude"] is not None:
        location = {"latitude": member["latitude"], "longitude": member["longitude"],
                    "at": member["location_at"], "accuracy": member["location_accuracy"]}
    telemetry = {"telephony": json.loads(member["telephony"]) if member["telephony"] else None,
                 "charging": flag_json(member["charging"]),
                 "lowPowerMode": flag_json(member["low_power_mode"]),
                 "signalSource": member["signal_source"]}
    details = {"phone": member["phone"], "name": member["name"], "status": status, "issues": issues,
               "lastCheckInAt": member["last_check_in_at"], "battery": member["battery"],
               "signal": member["signal"] or UNAVAILABLE, "location": location, "telemetry": telemetry}
    if member["last_reconnected_at"] is not None:
        details["lastCheckInRecovery"] = {"missedSince": member["last_missed_since"],
                                          "reconnectedAt": member["last_reconnected_at"]}
    return details


def new_join_code(q):
    while True:
        code = secrets.token_hex(3).upper()
        if not q("SELECT 1 FROM trip_groups WHERE join_code=?", (code,)).fetchone():
            return code


def remove_from_group(q, group_id, phone):
    q("DELETE FROM trip_members WHERE group_id=? AND phone=?", (group_id, phone))
    q("DELETE FROM trip_alerts WHERE group_id=? AND phone=?", (group_id, phone))
    q("DELETE FROM push_outbox WHERE group_id=? AND (phone=? OR recipient=?)", (group_id, phone, phone))


# ---------- My groups ----------

@groups.get("/groups")
@login_required
def list_groups():
    with db().transaction() as q:
        rows = q("""SELECT g.* FROM trip_groups g JOIN trip_members m ON m.group_id=g.id
                    WHERE m.phone=? ORDER BY g.name""", (g.phone,)).fetchall()
    return jsonify(groups=[group_json(row) for row in rows])


@groups.post("/groups")
@login_required
def create_group():
    """The caller becomes the leader and the first member."""
    name = json_body().get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
        raise BadRequest("Enter a group name (1 to 80 characters).")
    group_id = uuid.uuid4().hex
    with db().transaction() as q:
        q("INSERT INTO trip_groups (id, name, join_code, leader_phone) VALUES (?,?,?,?)",
          (group_id, name.strip(), new_join_code(q), g.phone))
        q("INSERT INTO trip_members (group_id, phone) VALUES (?,?)", (group_id, g.phone))
        return jsonify(group_json(get_group(q, group_id))), 201


@groups.post("/groups/join")
@login_required
def join_group():
    code = json_body().get("joinCode")
    if not isinstance(code, str) or not code.strip():
        raise BadRequest("Enter the group's join code.")
    with db().transaction() as q:
        group = q("SELECT * FROM trip_groups WHERE join_code=?", (code.strip().upper(),)).fetchone()
        if not group:
            raise NotFound("No group has that code.")
        if trip_state(group) == "ended":
            raise Conflict("This trip has ended.")
        if not get_member(q, group["id"], g.phone):
            # Joining a trip that is already under way counts as a first check-in.
            joined_at = now_ms() if trip_state(group) == "in_progress" else None
            q("INSERT INTO trip_members (group_id, phone, last_check_in_at) VALUES (?,?,?)",
              (group["id"], g.phone, joined_at))
    return jsonify(group_json(group))


# ---------- One group ----------

@groups.get("/groups/<group_id>")
@login_required
def trip_screen(group_id):
    """The trip and every member's status. This is what the trip screen shows."""
    now = now_ms()
    with db().transaction() as q:
        group = get_group(q, group_id)
        require_member(q, group, g.phone)
        members = q("""SELECT m.*, u.name FROM trip_members m JOIN hike_users u ON u.phone=m.phone
                       WHERE m.group_id=? ORDER BY u.name""", (group_id,)).fetchall()
    return jsonify(**group_json(group), members=[member_json(group, member, now) for member in members])


@groups.post("/groups/<group_id>/start")
@login_required
def start_trip(group_id):
    """Monitoring begins. Starting counts as everyone's first check-in."""
    now = now_ms()
    with db().transaction() as q:
        group = get_group(q, group_id)
        require_leader(group, g.phone, "start the trip")
        if trip_state(group) == "ended":
            raise Conflict("This trip has ended.")
        if trip_state(group) == "not_started":
            q("UPDATE trip_groups SET started_at=? WHERE id=?", (now, group_id))
            q("UPDATE trip_members SET last_check_in_at=? WHERE group_id=?", (now, group_id))
        return jsonify(group_json(get_group(q, group_id)))


@groups.post("/groups/<group_id>/end")
@login_required
def end_trip(group_id):
    """Everyone is back: check-ins and alerts stop."""
    with db().transaction() as q:
        group = get_group(q, group_id)
        require_leader(group, g.phone, "end the trip")
        if trip_state(group) == "not_started":
            raise Conflict("The trip has not started yet.")
        if trip_state(group) == "in_progress":
            q("UPDATE trip_groups SET ended_at=? WHERE id=?", (now_ms(), group_id))
        return jsonify(group_json(get_group(q, group_id)))


@groups.put("/groups/<group_id>/check-in-interval")
@login_required
def set_check_in_interval(group_id):
    minutes = json_body().get("checkInMinutes")
    if type(minutes) is not int or not 1 <= minutes <= 1440:
        raise BadRequest("checkInMinutes must be a whole number from 1 to 1440.")
    with db().transaction() as q:
        group = get_group(q, group_id)
        require_leader(group, g.phone, "change the check-in interval")
        if trip_state(group) == "ended":
            raise Conflict("This trip has ended.")
        q("UPDATE trip_groups SET check_in_minutes=? WHERE id=?", (minutes, group_id))
        updated = get_group(q, group_id)
        if trip_state(group) == "in_progress" and minutes != group["check_in_minutes"]:
            now = now_ms()
            members = q("SELECT * FROM trip_members WHERE group_id=?", (group_id,)).fetchall()
            for member in members:
                previous = first_missed_deadline(group, member, now)
                was_since = unreachable_since(group, member, now)
                still_since = unreachable_since(updated, member, now)
                preserve_missed_deadline(q, updated, member, previous, still_since, now)
                if was_since is not None and still_since is not None:
                    carry_over(q, group_id, member["phone"], was_since, still_since)
        return jsonify(group_json(updated))


@groups.post("/groups/<group_id>/check-in")
@login_required
def check_in(group_id):
    """ "I'm here": records the time, battery, signal and location of the caller.

    Also sent with every check-in (and so with every heartbeat): `telephony`, the phone's raw
    radio reading, `wifi` when Wi-Fi is the active connection, and the flags `charging` and
    `lowPowerMode`. The stored signal tier uses Wi-Fi first, then usable telephony, then the
    reported `signal` (rules in status.signal_tier).

    A phone without a connection queues its check-ins and sends them later, so each one is dated by
    when the phone took it (`observedAt` and `sentAt`, see server_time), between the trip's start
    and now. The position has its own time (`location.observedAt`) and `location.accuracy`. A bad
    time or accuracy is ignored, not refused.

    Battery, signal and telemetry are replaced by what is sent, unless the member already has a
    newer check-in. A check-in without a location keeps the last known one, and so does an older
    position. Only a check-in taken after Telstra's report clears lost_connection.
    """
    data = json_body()
    battery, signal, location = data.get("battery"), data.get("signal"), data.get("location")
    if battery is not None and (type(battery) not in (int, float) or not 0 <= battery <= 100):
        raise BadRequest("battery must be a number from 0 to 100.")
    if signal is not None and signal not in SIGNALS:
        raise BadRequest("signal must be good, fair, weak, none or unavailable.")
    if location is not None:
        valid = (isinstance(location, dict)
                 and type(location.get("latitude")) in (int, float) and -90 <= location["latitude"] <= 90
                 and type(location.get("longitude")) in (int, float) and -180 <= location["longitude"] <= 180)
        if not valid:
            raise BadRequest("location needs a latitude (-90 to 90) and a longitude (-180 to 180).")

    telephony = clean_telephony(data.get("telephony"))
    tier, source = signal_tier(telephony, signal, data.get("wifi"))
    sent_at = clean_time(data.get("sentAt"))

    now = now_ms()
    with db().transaction() as q:
        group = get_group(q, group_id)
        member = require_member(q, group, g.phone)
        if trip_state(group) != "in_progress":
            raise Conflict("The trip is not in progress.")
        observed = max(group["started_at"], server_time(clean_time(data.get("observedAt")), sent_at, now))
        was_unreachable_since = unreachable_since(group, member, now)
        previous_deadline = first_missed_deadline(group, member, now)
        check_in_advanced = observed > member["last_check_in_at"]

        if observed >= member["last_check_in_at"]:
            q("""UPDATE trip_members SET last_check_in_at=?, battery=?, signal=?, signal_source=?,
                 telephony=?, charging=?, low_power_mode=? WHERE group_id=? AND phone=?""",
              (observed, None if battery is None else round(battery), tier, source,
               json.dumps(telephony) if telephony else None,
               clean_flag(data.get("charging")), clean_flag(data.get("lowPowerMode")), group_id, g.phone))
        q("""UPDATE trip_members SET lost_connection_at=NULL
             WHERE group_id=? AND phone=? AND lost_connection_at<?""", (group_id, g.phone, observed))
        if location:
            # A position cannot be newer than the check-in that carries it.
            fixed_at = min(observed, server_time(clean_time(location.get("observedAt")), sent_at, now))
            accuracy = location.get("accuracy")
            q("""UPDATE trip_members SET latitude=?, longitude=?, location_at=?, location_accuracy=?
                 WHERE group_id=? AND phone=? AND (location_at IS NULL OR location_at<=?)""",
              (location["latitude"], location["longitude"], fixed_at,
               accuracy if in_range(accuracy, 0, 10 ** 7) else None, group_id, g.phone, fixed_at))

        member = get_member(q, group_id, g.phone)
        if now <= check_in_due(group, member):  # On time again, so any excuse for downtime is over.
            q("UPDATE trip_members SET excused_until=NULL WHERE group_id=? AND phone=?", (group_id, g.phone))
            member = get_member(q, group_id, g.phone)
        still_since = unreachable_since(group, member, now)
        preserve_missed_deadline(q, group, member, previous_deadline, still_since, now)
        if was_unreachable_since is not None and still_since is not None:
            carry_over(q, group_id, g.phone, was_unreachable_since, still_since)
        if check_in_advanced and previous_deadline is not None and still_since is None:
            q("""UPDATE trip_members SET last_missed_since=?, last_reconnected_at=?
                 WHERE group_id=? AND phone=?""", (previous_deadline, now, group_id, g.phone))
    minutes = group["check_in_minutes"]
    return jsonify(checkedInAt=observed, checkInMinutes=minutes,
                   nextCheckInDueAt=member["last_check_in_at"] + minutes * MINUTE)


@groups.post("/groups/<group_id>/leave")
@login_required
def leave_group(group_id):
    with db().transaction() as q:
        group = get_group(q, group_id)
        require_member(q, group, g.phone)
        if g.phone == group["leader_phone"]:
            raise Conflict("The leader cannot leave. Delete the group instead.")
        remove_from_group(q, group_id, g.phone)
    return jsonify(id=group_id, left=True)


@groups.delete("/groups/<group_id>/members/<phone>")
@login_required
def remove_member(group_id, phone):
    phone = normalize_phone(phone)
    with db().transaction() as q:
        group = get_group(q, group_id)
        require_leader(group, g.phone, "remove a member")
        if phone == g.phone:
            raise Conflict("The leader cannot be removed. Delete the group instead.")
        if not get_member(q, group_id, phone):
            raise NotFound("That person is not in this group.")
        remove_from_group(q, group_id, phone)
    return jsonify(id=group_id, removed=phone)


@groups.delete("/groups/<group_id>")
@login_required
def delete_group(group_id):
    with db().transaction() as q:
        group = get_group(q, group_id)
        require_leader(group, g.phone, "delete the group")
        q("DELETE FROM trip_alerts WHERE group_id=?", (group_id,))
        q("DELETE FROM push_outbox WHERE group_id=?", (group_id,))
        q("DELETE FROM trip_members WHERE group_id=?", (group_id,))
        q("DELETE FROM trip_groups WHERE id=?", (group_id,))
    return jsonify(id=group_id, deleted=True)
