import json
import math
import threading
from tempfile import TemporaryDirectory

from flask import Blueprint, current_app, jsonify, request
from werkzeug.exceptions import BadGateway, BadRequest, Conflict, Forbidden, NotFound, ServiceUnavailable

from . import family_sms, telstra_sandbox
from .heartbeat import Heartbeat
from .monitoring import evaluate
from .trip_store import LEADER_ID, MINUTE, TripStore, clock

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
                        evaluate(q, now(), app.config.get("TRIP_AREA"))
                    family_sms.dispatch(store, app.config)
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
    return current_app.extensions["trip_store"].transaction()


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
    with transaction() as q:
        now = now_ms()
        members = evaluate(q, now, current_app.config.get("TRIP_AREA"))
        schedule = Heartbeat.read(q).describe(now)
    return jsonify(groupName="Group Name", leaderId=LEADER_ID, members=members, heartbeat=schedule)


@trip.put("/group/heartbeat")
def configure_heartbeat():
    data = body()
    if data.get("memberId") != LEADER_ID:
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
