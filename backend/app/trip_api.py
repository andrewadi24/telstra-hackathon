import json
import math
import re
import threading
import uuid
from functools import wraps
from tempfile import TemporaryDirectory

from flask import Blueprint, current_app, g, jsonify, request
from werkzeug.exceptions import BadRequest, Conflict, Forbidden, NotFound

from . import push, telstra_sandbox
from .authentication import current_phone, normalize_phone
from .heartbeat import Heartbeat
from .monitoring import evaluate
from .telstra_mock import initial_evidence
from .trip_store import DEMO_GROUP_ID, GroupNotFound, MINUTE, TripStore, clock, initials, new_join_code

trip = Blueprint("trip", __name__)


def setup_monitoring(app):
    if app.testing and not app.config.get("TRIP_DB"):
        folder = TemporaryDirectory()
        app.extensions["trip_test_directory"] = folder
        app.config["TRIP_DB"] = f"{folder.name}/trip.sqlite3"
    store = TripStore(app.config.get("TRIP_DB") or f"{app.instance_path}/trip.sqlite3")
    app.extensions["trip_store"] = store
    now = app.config.setdefault("TRIP_CLOCK", clock)
    store.initialize(now())
    if not app.testing:
        def run_timer():
            timer = threading.Event()
            while True:
                timer.wait(15)
                try:
                    with store.transaction() as q:
                        groups = q("SELECT id FROM hike_groups WHERE started_at IS NOT NULL AND ended_at IS NULL").fetchall()
                    for group in groups:
                        try:
                            with store.transaction(group["id"]) as q:
                                evaluate(q, now(), app.config.get("TRIP_AREA"))
                            push.dispatch(store, group["id"])
                        except GroupNotFound:
                            continue  # The leader deleted the group during this sweep.
                except Exception:
                    app.logger.exception("Could not advance trip alerts")
        threading.Thread(target=run_timer, name="trip-alerts", daemon=True).start()


@trip.errorhandler(GroupNotFound)
def missing_group(_error):
    return jsonify(error="Unknown group."), 404


def body():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise BadRequest("Expected a JSON object.")
    return data


def member_row(q, phone):
    row = q("SELECT * FROM hike_members WHERE id=?", (phone,)).fetchone()
    if row is None:
        raise NotFound("Unknown trip member.")
    return row


def transaction():
    """A transaction on the tables of the trip loaded by @in_group."""
    return current_app.extensions["trip_store"].transaction(g.group["id"])


def in_group(members_only=True, in_progress=False):
    """For routes about one trip, /groups/<group_id>/...

    Before the route runs, this loads the trip into g.group and the logged-in
    member's phone into g.phone, and refuses anyone who is not a member.
    in_progress=True also refuses the call unless the trip has started and not ended.
    members_only=False is for Telstra's webhook, which has no login and names the
    trip with ?group= instead.
    """
    def decorate(route):
        @wraps(route)
        def checked(*args, group_id=None, **kwargs):
            group_id = group_id or request.args.get("group", "")
            phone = current_phone() if members_only else None
            with current_app.extensions["trip_store"].transaction() as q:
                row = group_row(q, group_id)
                if members_only and not is_member(q, group_id, phone):
                    raise Forbidden("Join this group first.")
            if in_progress and row["started_at"] is None:
                raise Conflict("The trip has not started yet.")
            if in_progress and row["ended_at"] is not None:
                raise Conflict("The trip has ended.")
            g.group, g.phone = dict(row), phone
            return route(*args, **kwargs)
        return checked
    return decorate


def group_summary(row):
    return {"id": row["id"], "name": row["name"], "joinCode": row["join_code"],
            "leaderId": row["leader_id"], "startedAt": row["started_at"], "endedAt": row["ended_at"],
            "isDefault": row["id"] == DEMO_GROUP_ID}


def group_row(q, group_id):
    if not re.fullmatch(r"[0-9a-f]{32}", group_id):
        raise BadRequest("Invalid group ID.")
    row = q("SELECT * FROM hike_groups WHERE id=?", (group_id,)).fetchone()
    if not row:
        raise NotFound("Unknown group.")
    return row


def is_member(q, group_id, phone):
    return q("SELECT 1 FROM hike_group_memberships WHERE group_id=? AND member_id=?",
             (group_id, phone)).fetchone() is not None


def add_group_member(q, group_id, phone, now):
    """Add the person to the group under their profile name. Joining twice changes nothing."""
    if is_member(q, group_id, phone):
        return
    name = q("SELECT name FROM hike_users WHERE phone=?", (phone,)).fetchone()["name"]
    scoped = TripStore.group_query(q, group_id)
    sample = {"signal": "unknown", "signalLabel": "Waiting for check-in",
              "battery": None, "location": None, "source": "waiting"}
    scoped("INSERT INTO hike_members (id,name,initials,seen,sample,evidence,lost) VALUES (?,?,?,?,?,?,?)",
           (phone, name, initials(name), now, json.dumps(sample),
            json.dumps(initial_evidence(phone, now)), None))
    q("INSERT INTO hike_group_memberships (group_id,member_id) VALUES (?,?)", (group_id, phone))


@trip.get("/groups")
def list_groups():
    phone = current_phone()
    with current_app.extensions["trip_store"].transaction() as q:
        rows = q("""SELECT g.* FROM hike_groups g
                    JOIN hike_group_memberships m ON m.group_id=g.id
                    WHERE m.member_id=? ORDER BY g.name,g.id""", (phone,)).fetchall()
    return jsonify(groups=[group_summary(row) for row in rows])


@trip.post("/groups")
def create_group():
    phone = current_phone()
    data = body()
    group_name = data.get("groupName")
    if not isinstance(group_name, str) or not 1 <= len(group_name.strip()) <= 80:
        raise BadRequest("Enter a group name between 1 and 80 characters.")
    group_id = data.get("requestId") or uuid.uuid4().hex
    if not isinstance(group_id, str) or not re.fullmatch(r"[0-9a-f]{32}", group_id):
        raise BadRequest("Invalid request ID.")
    store = current_app.extensions["trip_store"]
    with store.transaction() as q:
        existing = q("SELECT * FROM hike_groups WHERE id=?", (group_id,)).fetchone()
        if existing:
            if existing["leader_id"] != phone or existing["name"] != group_name.strip():
                raise Conflict("This request ID has already been used.")
            return jsonify(group_summary(existing))
        if q("SELECT id FROM hike_deleted_groups WHERE id=?", (group_id,)).fetchone():
            raise Conflict("This group was already deleted.")
        q("INSERT INTO hike_groups (id,name,join_code,leader_id,started_at) VALUES (?,?,?,?,?)",
          (group_id, group_name.strip(), new_join_code(q), phone, None))
        now = now_ms()
        store.initialize_trip(TripStore.group_query(q, group_id), now)
        add_group_member(q, group_id, phone, now)
        row = q("SELECT * FROM hike_groups WHERE id=?", (group_id,)).fetchone()
    return jsonify(group_summary(row)), 201


@trip.delete("/groups/<group_id>")
def delete_group(group_id):
    actor = current_phone()
    if not re.fullmatch(r"[0-9a-f]{32}", group_id):
        raise BadRequest("Invalid group ID.")
    store = current_app.extensions["trip_store"]
    with store.transaction() as q:
        group = q("SELECT leader_id FROM hike_groups WHERE id=?", (group_id,)).fetchone()
        owner = group or q("SELECT leader_id FROM hike_deleted_groups WHERE id=?", (group_id,)).fetchone()
        if owner is None:
            raise NotFound("Unknown group.")
        if owner["leader_id"] != actor:
            raise Forbidden("Only the group leader can delete the group.")
        if group:
            store.delete_group(q, group_id, actor)
    return jsonify(id=group_id, deleted=True)


@trip.post("/groups/join")
def join_group():
    phone = current_phone()
    code = body().get("joinCode")
    if not isinstance(code, str) or not re.fullmatch(r"[0-9A-F]{8}", code.strip().upper()):
        raise BadRequest("Enter the eight-character group code.")
    with current_app.extensions["trip_store"].transaction() as q:
        row = q("SELECT * FROM hike_groups WHERE join_code=?", (code.strip().upper(),)).fetchone()
        if not row:
            raise NotFound("No group has that code.")
        add_group_member(q, row["id"], phone, now_ms())
    return jsonify(group_summary(row))


@trip.post("/groups/<group_id>/start")
def start_trip(group_id):
    actor = current_phone()
    with current_app.extensions["trip_store"].transaction() as q:
        row = group_row(q, group_id)
        if actor != row["leader_id"]:
            raise Forbidden("Only the group leader can start the trip.")
        if row["ended_at"] is not None:
            raise Conflict("The trip has ended.")
        if row["started_at"] is None:
            now = now_ms()
            scoped = TripStore.group_query(q, group_id)
            scoped("UPDATE hike_members SET seen=?", (now,))
            scoped("UPDATE hike_heartbeat SET anchor=? WHERE id=1", (now,))
            q("UPDATE hike_groups SET started_at=? WHERE id=?", (now, group_id))
            row = group_row(q, group_id)
    return jsonify(group_summary(row))


@trip.post("/groups/<group_id>/end")
def end_trip(group_id):
    """Everyone is back: stop check-ins and alerts. The group and its history stay."""
    actor = current_phone()
    with current_app.extensions["trip_store"].transaction() as q:
        row = group_row(q, group_id)
        if actor != row["leader_id"]:
            raise Forbidden("Only the group leader can end the trip.")
        if row["started_at"] is None:
            raise Conflict("The trip has not started yet.")
        if row["ended_at"] is None:
            q("UPDATE hike_groups SET ended_at=? WHERE id=?", (now_ms(), group_id))
            row = group_row(q, group_id)
    return jsonify(group_summary(row))


@trip.post("/groups/<group_id>/leave")
def leave_group(group_id):
    phone = current_phone()
    store = current_app.extensions["trip_store"]
    with store.transaction() as q:
        row = group_row(q, group_id)
        if phone == row["leader_id"]:
            raise Conflict("The leader cannot leave. Delete the trip instead.")
        if not is_member(q, group_id, phone):
            raise Forbidden("Join this group first.")
        store.remove_member(q, group_id, phone)
    return jsonify(id=group_id, left=True)


@trip.delete("/groups/<group_id>/members/<phone>")
def remove_member(group_id, phone):
    actor, phone = current_phone(), normalize_phone(phone)
    store = current_app.extensions["trip_store"]
    with store.transaction() as q:
        row = group_row(q, group_id)
        if actor != row["leader_id"]:
            raise Forbidden("Only the group leader can remove a member.")
        if phone == actor:
            raise Conflict("The leader cannot be removed. Delete the trip instead.")
        if not is_member(q, group_id, phone):
            raise NotFound("Unknown trip member.")
        store.remove_member(q, group_id, phone)
    return jsonify(id=group_id, removed=phone)


def now_ms():
    return current_app.config["TRIP_CLOCK"]()


def timestamp(value, now):
    if type(value) is not int or not 0 < value <= now + 60_000:
        raise BadRequest("Use an observation time in Unix milliseconds.")
    return value


def in_range(value, low, high):
    return type(value) in (int, float) and low <= value <= high and math.isfinite(value)


SERVICE_STATES = ("in_service", "out_of_service", "emergency_only", "power_off",
                  "unknown", "unavailable", "permission_denied")


def clean_telephony(value):
    """The phone's raw radio reading, or None if it is missing or malformed.

    A bad reading is dropped instead of rejected: the mobile queue sends check-ins in order and
    stops at the first refusal, so one odd value must never hold back a hiker's check-ins.
    Unknown keys are dropped and missing ones become None.
    """
    if not isinstance(value, dict) or value.get("serviceState") not in SERVICE_STATES:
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
    return {field: value.get(field) for field in (
        "serviceState", "rsrp", "rsrq", "technology", "apiLevel", "serviceStateAt", "signalAt")}


def check_sample(data, now):
    key = data.get("id")
    if not isinstance(key, str) or not 1 <= len(key) <= 100:
        raise BadRequest("Check-in ID is required.")
    observed = timestamp(data.get("observedAt"), now)
    if data.get("signal") not in ("good", "fair", "weak", "no_signal", "unknown", "connected"):
        raise BadRequest("Unrecognised signal value.")
    battery = data.get("battery")
    if battery is not None and not in_range(battery, 0, 100):
        raise BadRequest("Battery must be a percentage.")
    loc = data.get("location")
    if loc is not None and (not isinstance(loc, dict)
            or not in_range(loc.get("latitude"), -90, 90)
            or not in_range(loc.get("longitude"), -180, 180)):
        raise BadRequest("Invalid coordinates.")
    return key, observed


def idle_members(q, label, reason):
    """The member list while nobody is being monitored (before the start and after the end)."""
    return [{"id": row["id"], "name": row["name"], "initials": row["initials"],
             "avatarStatus": "ok", "summaryGroup": "ok", "badgeVariant": "good",
             "badgeLabel": label, "subtitle": reason, "reason": reason,
             "lastSeenMinutes": 0, "missedHeartbeats": 0, "alerts": [], "claimedBy": None,
             "incidentId": None, "telemetry": json.loads(row["sample"])}
            for row in q("SELECT * FROM hike_members ORDER BY name").fetchall()]


@trip.get("/groups/<group_id>")
@in_group()
def group():
    selected = g.group
    with transaction() as q:
        now = now_ms()
        if selected["started_at"] is None:
            members = idle_members(q, "Waiting", "Waiting for the leader to start the trip.")
        elif selected["ended_at"] is not None:
            members = idle_members(q, "Trip ended", "The trip has ended.")
        else:
            members = evaluate(q, now, current_app.config.get("TRIP_AREA"))
        schedule = Heartbeat.read(q).describe(now)
    return jsonify(groupName=selected["name"], leaderId=selected["leader_id"],
                   groupId=selected["id"], joinCode=selected["join_code"],
                   startedAt=selected["started_at"], endedAt=selected["ended_at"],
                   members=members, heartbeat=schedule)


@trip.put("/groups/<group_id>/check-in-interval")
@in_group()
def configure_check_in_interval():
    data = body()
    if g.phone != g.group["leader_id"]:
        raise Forbidden("Only the group leader can change the check-in interval.")
    minutes = data.get("intervalMinutes")
    if type(minutes) is not int or not 1 <= minutes <= 1440:
        raise BadRequest("intervalMinutes must be a whole number from 1 to 1440.")
    with transaction() as q:
        schedule = Heartbeat.read(q)
        now = now_ms()
        if minutes * MINUTE != schedule.interval:
            q("UPDATE hike_heartbeat SET interval_ms=?, anchor=? WHERE id=1",
              (minutes * MINUTE, schedule.slot(now)))
        return jsonify(Heartbeat.read(q).describe(now))


@trip.post("/groups/<group_id>/check-in")
@in_group(in_progress=True)
def check_in():
    phone = g.phone  # Always the logged-in member, from the token.
    data = body()
    now = now_ms()
    key, observed = check_sample(data, now)
    if observed < g.group["started_at"]:
        raise BadRequest("This check-in is from before the trip started.")
    sample = {field: data.get(field) for field in (
        "signal", "battery", "location", "transport", "strengthPercent", "observedAt")}
    sample["telephony"] = clean_telephony(data.get("telephony"))
    for flag in ("charging", "lowPowerMode"):  # Battery context: a dying phone is not a lost signal.
        sample[flag] = data[flag] if type(data.get(flag)) is bool else None
    sample["source"] = "phone"
    if "heartbeatAt" in data:
        slot = timestamp(data["heartbeatAt"], now)
        if slot > observed:
            raise BadRequest("The heartbeat cannot precede its scheduled time.")
        sample["heartbeatAt"] = slot
    if sample["signal"] == "unknown":
        sample["signalLabel"] = "Unknown"
    elif sample["signal"] == "connected":
        sample["signalLabel"] = "Connected"
    payload = json.dumps(sample, sort_keys=True)
    with transaction() as q:
        member = member_row(q, phone)
        prior = q("SELECT payload FROM hike_checkins WHERE member_id=? AND sample_id=?",
                  (phone, key)).fetchone()
        if prior and prior["payload"] != payload:
            # Two handsets may represent the same demo hiker. Keep the first
            # reading for that scheduled slot and acknowledge the second queue.
            same_heartbeat = ("heartbeatAt" in sample and key == f"{sample['heartbeatAt']}-heartbeat"
                              and json.loads(prior["payload"]).get("heartbeatAt") == sample["heartbeatAt"])
            if not same_heartbeat:
                raise Conflict("This check-in ID already has different telemetry.")
        if not prior:
            q("INSERT INTO hike_checkins VALUES (?,?,?)", (phone, key, payload))
            previous = json.loads(member["sample"])
            if observed >= member["seen"] or previous["source"] == "fixture":
                latest = dict(sample)
                if latest["location"]:
                    latest["location"] = {"observedAt": observed, **latest["location"]}
                else:  # No GPS fix this time: keep the last known position.
                    latest["location"] = previous.get("location")
                q("UPDATE hike_members SET seen=?, sample=? WHERE id=?", (observed, json.dumps(latest), phone))
                if member["lost"] is None or observed > member["lost"]:
                    q("UPDATE hike_members SET lost=NULL WHERE id=?", (phone,))
                    evidence = json.loads(member["evidence"])
                    if evidence["expectedUntil"] is not None and observed >= evidence["expectedUntil"]:
                        evidence["expectedUntil"] = None
                        q("UPDATE hike_members SET evidence=? WHERE id=?", (json.dumps(evidence), phone))
        evaluate(q, now, current_app.config.get("TRIP_AREA"))
    return jsonify(id=key, accepted=True)


@trip.post("/webhooks/telstra_loss_of_connectivity")
@in_group(members_only=False, in_progress=True)
def loss():
    """Telstra reports that a phone lost connection. Called as ...?group=<id>&phone=<number>."""
    data = body()
    now = now_ms()
    observed = timestamp(data.get("observedAt", now), now)
    lost_phone = normalize_phone(str(request.args.get("phone") or data.get("phone", "")))
    with transaction() as q:
        member = member_row(q, lost_phone)
        if observed >= member["seen"] and observed > (member["lost"] or 0):
            q("UPDATE hike_members SET lost=? WHERE id=?", (observed, member["id"]))
        evaluate(q, now, current_app.config.get("TRIP_AREA"))
    return jsonify(status="ok")


@trip.post("/groups/<group_id>/members/<phone>/mock-signals")
@in_group(in_progress=True)
def mock_signals(phone):
    phone = normalize_phone(phone)
    data = body()
    allowed = {"currentOutage", "verificationResult", "expectedUntil"}
    if not data or not set(data) <= allowed:
        raise BadRequest("Supply currentOutage, verificationResult or expectedUntil.")
    if "currentOutage" in data and type(data["currentOutage"]) is not bool:
        raise BadRequest("currentOutage must be boolean.")
    if "verificationResult" in data and data["verificationResult"] not in ("TRUE", "FALSE", "PARTIAL"):
        raise BadRequest("Invalid verification result.")
    deadline = data.get("expectedUntil")
    if deadline is not None and (type(deadline) is not int or deadline <= 0):
        raise BadRequest("expectedUntil must be a Unix millisecond timestamp or null.")
    if "verificationResult" in data:
        data.update(verifiedAt=now_ms(), verificationResponse=None)
    if "currentOutage" in data:
        data["availabilityResponse"] = None
    return update_evidence(phone, data)


def update_evidence(phone, changes):
    with transaction() as q:
        evidence = json.loads(member_row(q, phone)["evidence"])
        evidence.update(changes)
        q("UPDATE hike_members SET evidence=? WHERE id=?", (json.dumps(evidence), phone))
        members = evaluate(q, now_ms(), current_app.config.get("TRIP_AREA"))
    return jsonify(next(m for m in members if m["id"] == phone))


@trip.post("/groups/<group_id>/members/<phone>/sandbox-signals")
@in_group(in_progress=True)
def sandbox_signals(phone):
    phone = normalize_phone(phone)
    with transaction() as q:
        member_row(q, phone)
    return update_evidence(phone, telstra_sandbox.read_signals(phone))


@trip.post("/groups/<group_id>/members/<phone>/sandbox-subscription")
@in_group()
def sandbox_subscription(phone):
    phone = normalize_phone(phone)
    with transaction() as q:
        member_row(q, phone)
    return jsonify(telstra_sandbox.subscribe(phone, g.group["id"]))


@trip.post("/groups/<group_id>/incidents/<incident>/claim")
@in_group(in_progress=True)
def claim(incident):
    actor = g.phone
    with transaction() as q:
        member_row(q, actor)
        members = evaluate(q, now_ms(), current_app.config.get("TRIP_AREA"))
        subject = next((m for m in members if m["incidentId"] == incident), None)
        if subject is None:
            raise Conflict("This alert is no longer active.")
        if subject["id"] == actor or len(subject["alerts"]) < 2:
            raise Conflict("Only another member can claim an active group alert.")
        if subject["claimedBy"] not in (None, actor):
            raise Conflict("Another group member has already claimed this alert.")
        q("UPDATE hike_members SET claimed_by=? WHERE incident=?", (actor, incident))
    return jsonify(incidentId=incident, claimedBy=actor)


@trip.get("/groups/<group_id>/incidents/<incident>/alerts")
@in_group()
def alert_history(incident):
    with transaction() as q:
        rows = q("""SELECT a.stage,a.member_id AS phone,a.issued,a.message,
                 CASE WHEN a.stage='family_sms' THEN 'not_sent' END AS delivery
                 FROM hike_alerts a WHERE a.incident=? ORDER BY a.issued""",
                 (incident,)).fetchall()
    if not rows:
        raise NotFound("Unknown incident.")
    recipients = {"nudge": "hiker", "group": "group", "family_sms": "nobody (SMS is switched off)",
                  "guidance": "group"}
    return jsonify([dict(row) | {"recipient": recipients[row["stage"]]} for row in rows])
