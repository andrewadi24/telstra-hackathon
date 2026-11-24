import json
import math
import re
import threading
import uuid
from tempfile import TemporaryDirectory

from flask import Blueprint, current_app, jsonify, request
from werkzeug.exceptions import BadGateway, BadRequest, Conflict, Forbidden, NotFound, ServiceUnavailable

from . import family_sms, telstra_sandbox
from .heartbeat import Heartbeat
from .monitoring import evaluate
from .telstra_mock import initial_evidence
from .trip_store import DEMO_GROUP_ID, DEMO_MEMBER_IDS, GroupNotFound, MINUTE, TripStore, clock, new_join_code

trip = Blueprint("trip", __name__)


def setup_monitoring(app):
    if app.testing and not app.config.get("TRIP_DB"):
        folder = TemporaryDirectory()
        app.extensions["trip_test_directory"] = folder
        app.config["TRIP_DB"] = f"{folder.name}/trip.sqlite3"
    store = TripStore(app.config.get("TRIP_DB") or f"{app.instance_path}/trip.sqlite3",
                      app.config.get("POSTGRES_URL"))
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
                        groups = q("SELECT id FROM hike_groups WHERE started_at IS NOT NULL").fetchall()
                    for group in groups:
                        try:
                            with store.transaction(group["id"]) as q:
                                evaluate(q, now(), app.config.get("TRIP_AREA"))
                            family_sms.dispatch(store, app.config, group["id"])
                        except GroupNotFound:
                            continue  # The leader deleted the group during this sweep.
                except Exception:
                    app.logger.exception("Could not advance trip alerts")
        threading.Thread(target=run_timer, name="trip-alerts", daemon=True).start()


@trip.errorhandler(BadRequest)
@trip.errorhandler(Forbidden)
@trip.errorhandler(NotFound)
@trip.errorhandler(Conflict)
@trip.errorhandler(BadGateway)
@trip.errorhandler(ServiceUnavailable)
def error_response(error):
    return jsonify(error=error.description), error.code


@trip.errorhandler(GroupNotFound)
def missing_group(_error):
    return error_response(NotFound("Unknown group."))


def body():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise BadRequest("Expected a JSON object.")
    return data


def member_row(q, member_id):
    row = q("SELECT * FROM hike_members WHERE id=?", (member_id,)).fetchone()
    if row is None:
        raise NotFound("Unknown trip member.")
    return row


def transaction():
    group_id = request.headers.get("X-Trip-Group-Id") or DEMO_GROUP_ID
    return current_app.extensions["trip_store"].transaction(group_id)


def selected_group():
    explicit_group_id = request.headers.get("X-Trip-Group-Id")
    group_id = explicit_group_id or DEMO_GROUP_ID
    if not re.fullmatch(r"[0-9a-f]{32}", group_id):
        raise BadRequest("Invalid group ID.")
    store = current_app.extensions["trip_store"]
    with store.transaction() as q:
        row = q("SELECT * FROM hike_groups WHERE id=?", (group_id,)).fetchone()
        if not row:
            raise NotFound("Unknown group.")
        if explicit_group_id:
            member_id = request.headers.get("X-Trip-Member-Id")
            membership = q("SELECT member_id FROM hike_group_memberships WHERE group_id=? AND member_id=?",
                           (group_id, member_id)).fetchone()
            if not membership:
                raise Forbidden("Join this group first.")
    return dict(row)


@trip.before_request
def check_selected_group():
    if request.headers.get("X-Trip-Group-Id") and request.endpoint != "trip.delete_group":
        group = selected_group()
        if group["started_at"] is None and request.endpoint in {
            "trip.check_in", "trip.loss", "trip.mock_signals", "trip.sandbox_signals", "trip.claim",
        }:
            raise Conflict("The trip has not started yet.")


def group_summary(row):
    return {"id": row["id"], "name": row["name"], "joinCode": row["join_code"],
            "leaderId": row["leader_id"], "startedAt": row["started_at"],
            "isDefault": row["id"] == DEMO_GROUP_ID}


def identity(data):
    member_id = data.get("memberId")
    name = data.get("name")
    if not isinstance(member_id, str) or not re.fullmatch(r"[0-9a-f]{32}", member_id):
        raise BadRequest("A valid member ID is required.")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
        raise BadRequest("Enter a name between 1 and 80 characters.")
    return member_id, name.strip()


def add_group_member(q, group_id, member_id, name, now):
    existing = q("SELECT member_id FROM hike_group_memberships WHERE group_id=? AND member_id=?",
                 (group_id, member_id)).fetchone()
    if existing:
        return
    scoped = TripStore.group_query(q, group_id)
    initials = "".join(part[0].upper() for part in name.split()[:2])
    sample = {"signal": "unknown", "signalLabel": "Waiting for check-in",
              "battery": None, "location": None, "source": "waiting"}
    scoped("INSERT INTO hike_members (id,name,initials,seen,sample,evidence,lost) VALUES (?,?,?,?,?,?,?)",
           (member_id, name, initials, now, json.dumps(sample),
            json.dumps(initial_evidence(member_id, now)), None))
    q("INSERT INTO hike_group_memberships (group_id,member_id) VALUES (?,?)", (group_id, member_id))


@trip.get("/groups")
def list_groups():
    member_id = request.args.get("memberId", "")
    if member_id not in DEMO_MEMBER_IDS and not re.fullmatch(r"[0-9a-f]{32}", member_id):
        raise BadRequest("A valid member ID is required.")
    demo_member_id = request.args.get("demoMemberId")
    with current_app.extensions["trip_store"].transaction() as q:
        rows = q("""SELECT g.* FROM hike_groups g
                    JOIN hike_group_memberships m ON m.group_id=g.id
                    WHERE m.member_id=? ORDER BY g.name,g.id""", (member_id,)).fetchall()
        groups = [group_summary(row) for row in rows]
        if demo_member_id in DEMO_MEMBER_IDS and not any(group["isDefault"] for group in groups):
            demo = q("""SELECT g.* FROM hike_groups g
                        JOIN hike_group_memberships m ON m.group_id=g.id
                        WHERE g.id=? AND m.member_id=?""", (DEMO_GROUP_ID, demo_member_id)).fetchone()
            if demo:
                groups.insert(0, {**group_summary(demo), "memberId": demo_member_id})
    return jsonify(groups=groups)


@trip.post("/groups")
def create_group():
    data = body()
    member_id, name = identity(data)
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
            if existing["leader_id"] != member_id or existing["name"] != group_name.strip():
                raise Conflict("This request ID has already been used.")
            return jsonify(group_summary(existing))
        if q("SELECT id FROM hike_deleted_groups WHERE id=?", (group_id,)).fetchone():
            raise Conflict("This group was already deleted.")
        q("INSERT INTO hike_groups (id,name,join_code,leader_id,started_at) VALUES (?,?,?,?,?)",
          (group_id, group_name.strip(), new_join_code(q), member_id, None))
        now = now_ms()
        store.initialize_trip(TripStore.group_query(q, group_id), now)
        add_group_member(q, group_id, member_id, name, now)
        row = q("SELECT * FROM hike_groups WHERE id=?", (group_id,)).fetchone()
    return jsonify(group_summary(row)), 201


@trip.delete("/groups/<group_id>")
def delete_group(group_id):
    actor = body().get("memberId")
    if not re.fullmatch(r"[0-9a-f]{32}", group_id):
        raise BadRequest("Invalid group ID.")
    if not isinstance(actor, str) or not (
        re.fullmatch(r"[0-9a-f]{32}", actor) or (group_id == DEMO_GROUP_ID and actor in DEMO_MEMBER_IDS)
    ):
        raise BadRequest("A valid member ID is required.")
    if request.headers.get("X-Trip-Group-Id") and (
        request.headers["X-Trip-Group-Id"] != group_id or request.headers.get("X-Trip-Member-Id") != actor
    ):
        raise Forbidden("The request must match the selected group and member.")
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
    data = body()
    member_id, name = identity(data)
    code = data.get("joinCode")
    if not isinstance(code, str) or not re.fullmatch(r"[0-9A-F]{8}", code.strip().upper()):
        raise BadRequest("Enter the eight-character group code.")
    with current_app.extensions["trip_store"].transaction() as q:
        row = q("SELECT * FROM hike_groups WHERE join_code=?", (code.strip().upper(),)).fetchone()
        if not row:
            raise NotFound("No group has that code.")
        add_group_member(q, row["id"], member_id, name, now_ms())
    return jsonify(group_summary(row))


@trip.post("/groups/<group_id>/start")
def start_trip(group_id):
    actor = body().get("memberId")
    if not re.fullmatch(r"[0-9a-f]{32}", group_id):
        raise BadRequest("Invalid group ID.")
    with current_app.extensions["trip_store"].transaction() as q:
        row = q("SELECT * FROM hike_groups WHERE id=?", (group_id,)).fetchone()
        if not row:
            raise NotFound("Unknown group.")
        if actor != row["leader_id"]:
            raise Forbidden("Only the group leader can start the trip.")
        if row["started_at"] is None:
            now = now_ms()
            scoped = TripStore.group_query(q, group_id)
            scoped("UPDATE hike_members SET seen=?", (now,))
            scoped("UPDATE hike_heartbeat SET anchor=? WHERE id=1", (now,))
            q("UPDATE hike_groups SET started_at=? WHERE id=?", (now, group_id))
            row = q("SELECT * FROM hike_groups WHERE id=?", (group_id,)).fetchone()
    return jsonify(group_summary(row))


def now_ms():
    return current_app.config["TRIP_CLOCK"]()


def timestamp(value, now):
    if type(value) is not int or not 0 < value <= now + 60_000:
        raise BadRequest("Use an observation time in Unix milliseconds.")
    return value


def in_range(value, low, high):
    return type(value) in (int, float) and low <= value <= high and math.isfinite(value)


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


@trip.get("/group")
def group():
    selected = selected_group()
    with transaction() as q:
        now = now_ms()
        if selected["started_at"] is None:
            members = [{"id": row["id"], "name": row["name"], "initials": row["initials"],
                        "avatarStatus": "ok", "summaryGroup": "ok", "badgeVariant": "good",
                        "badgeLabel": "Waiting", "subtitle": "Waiting for trip to start",
                        "lastSeenMinutes": 0, "missedHeartbeats": 0, "alerts": [],
                        "reason": "Waiting for the leader to start the trip.", "claimedBy": None,
                        "incidentId": None, "telemetry": json.loads(row["sample"])}
                       for row in q("SELECT * FROM hike_members ORDER BY name").fetchall()]
        else:
            members = evaluate(q, now, current_app.config.get("TRIP_AREA"))
        schedule = Heartbeat.read(q).describe(now)
    return jsonify(groupName=selected["name"], leaderId=selected["leader_id"],
                   groupId=selected["id"], joinCode=selected["join_code"], startedAt=selected["started_at"],
                   members=members, heartbeat=schedule)


@trip.put("/group/heartbeat")
def configure_heartbeat():
    data = body()
    selected = selected_group()
    leader = selected["leader_id"]
    if data.get("memberId") != leader or (
        request.headers.get("X-Trip-Group-Id") and request.headers.get("X-Trip-Member-Id") != leader
    ):
        raise Forbidden("Only the trip leader can change the heartbeat interval.")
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


@trip.post("/members/<member_id>/check-ins")
def check_in(member_id):
    if request.headers.get("X-Trip-Group-Id") and request.headers.get("X-Trip-Member-Id") != member_id:
        raise Forbidden("Check-ins must belong to the selected member.")
    data = body()
    now = now_ms()
    key, observed = check_sample(data, now)
    sample = {field: data.get(field) for field in (
        "signal", "battery", "location", "transport", "strengthPercent", "observedAt")}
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
        member = member_row(q, member_id)
        prior = q("SELECT payload FROM hike_checkins WHERE member_id=? AND sample_id=?",
                  (member_id, key)).fetchone()
        if prior and prior["payload"] != payload:
            # Two handsets may represent the same demo hiker. Keep the first
            # reading for that scheduled slot and acknowledge the second queue.
            same_heartbeat = ("heartbeatAt" in sample and key == f"{sample['heartbeatAt']}-heartbeat"
                              and json.loads(prior["payload"]).get("heartbeatAt") == sample["heartbeatAt"])
            if not same_heartbeat:
                raise Conflict("This check-in ID already has different telemetry.")
        if not prior:
            q("INSERT INTO hike_checkins VALUES (?,?,?)", (member_id, key, payload))
            if observed >= member["seen"] or json.loads(member["sample"])["source"] == "fixture":
                q("UPDATE hike_members SET seen=?, sample=? WHERE id=?", (observed, payload, member_id))
                if member["lost"] is None or observed > member["lost"]:
                    q("UPDATE hike_members SET lost=NULL WHERE id=?", (member_id,))
                    evidence = json.loads(member["evidence"])
                    if evidence["expectedUntil"] is not None and observed >= evidence["expectedUntil"]:
                        evidence["expectedUntil"] = None
                        q("UPDATE hike_members SET evidence=? WHERE id=?", (json.dumps(evidence), member_id))
        evaluate(q, now, current_app.config.get("TRIP_AREA"))
    return jsonify(id=key, accepted=True)


@trip.post("/webhooks/telstra_loss_of_connectivity")
def loss():
    data = body()
    now = now_ms()
    observed = timestamp(data.get("observedAt", now), now)
    with transaction() as q:
        member = member_row(q, str(request.args.get("memberId") or data.get("memberId", "")))
        if observed >= member["seen"] and observed > (member["lost"] or 0):
            q("UPDATE hike_members SET lost=? WHERE id=?", (observed, member["id"]))
        evaluate(q, now, current_app.config.get("TRIP_AREA"))
    return jsonify(status="ok")


@trip.post("/members/<member_id>/mock-signals")
def mock_signals(member_id):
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
    return update_evidence(member_id, data)


def update_evidence(member_id, changes):
    with transaction() as q:
        evidence = json.loads(member_row(q, member_id)["evidence"])
        evidence.update(changes)
        q("UPDATE hike_members SET evidence=? WHERE id=?", (json.dumps(evidence), member_id))
        members = evaluate(q, now_ms(), current_app.config.get("TRIP_AREA"))
    return jsonify(next(m for m in members if m["id"] == member_id))


@trip.post("/members/<member_id>/sandbox-signals")
def sandbox_signals(member_id):
    with transaction() as q:
        member_row(q, member_id)
    return update_evidence(member_id, telstra_sandbox.read_signals(member_id))


@trip.post("/members/<member_id>/sandbox-subscription")
def sandbox_subscription(member_id):
    with transaction() as q:
        member_row(q, member_id)
    return jsonify(telstra_sandbox.subscribe(member_id))


@trip.post("/incidents/<incident>/claim")
def claim(incident):
    actor = body().get("memberId")
    if request.headers.get("X-Trip-Group-Id") and request.headers.get("X-Trip-Member-Id") != actor:
        raise Forbidden("The claimant must be the selected member.")
    if not isinstance(actor, str):
        raise BadRequest("memberId is required.")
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


@trip.get("/incidents/<incident>/alerts")
def alert_history(incident):
    with transaction() as q:
        rows = q("""SELECT a.stage,a.member_id,a.issued,a.message,
                 CASE WHEN a.stage='family_sms' THEN COALESCE(d.state,'simulated') END AS delivery
                 FROM hike_alerts a LEFT JOIN hike_sms_delivery d ON d.incident=a.incident
                 WHERE a.incident=? ORDER BY a.issued""",
                 (incident,)).fetchall()
    if not rows:
        raise NotFound("Unknown incident.")
    recipients = {"nudge": "hiker", "group": "group", "family_sms": "family contact",
                  "guidance": "group"}
    return jsonify([dict(row) | {"recipient": recipients[row["stage"]]} for row in rows])
