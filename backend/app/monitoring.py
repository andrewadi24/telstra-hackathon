import json
import uuid
from math import asin, cos, radians, sin, sqrt

from .heartbeat import Heartbeat
from .telstra_mock import demo_phone, location_verification, network_availability
from .trip_store import MINUTE

OVERDUE_AFTER = 30 * MINUTE
SIGNAL_LABELS = {"good": "Good", "fair": "Fair", "weak": "Weak", "no_signal": "No signal",
                 "connected": "Connected", "unknown": "Unknown"}
STAGES = (
    ("nudge", 0, "Please check in when you can."),
    ("group", 2 * MINUTE, "Group check requested. One hiker can claim the follow-up."),
    ("family_sms", 5 * MINUTE, "Hiking app demo: {name} has missed a trip check-in. Please contact the group leader if you have heard from them."),
    ("guidance", 10 * MINUTE, "If you believe someone is in immediate danger in Australia, call 000."),
)


def gps_area_match(fix, area, now, max_age):
    if not area or not fix:
        return None
    accuracy, observed = fix.get("accuracy"), fix.get("observedAt")
    if not isinstance(accuracy, (int, float)) or accuracy < 0 or not isinstance(observed, (int, float)):
        return None
    if not 0 <= now - observed <= max_age:
        return None
    lat, lon, radius = area
    a = sin(radians(fix["latitude"] - lat) / 2) ** 2 + (
        cos(radians(lat)) * cos(radians(fix["latitude"])) *
        sin(radians(fix["longitude"] - lon) / 2) ** 2)
    distance = 12_742_000 * asin(sqrt(min(1, max(0, a))))
    if distance > radius + accuracy:
        return "outside"
    if distance + accuracy <= radius:
        return "inside"
    return None


def classify(member, sample, evidence, availability, verification, now, heartbeat, area_match, location_source):
    age = now - member["seen"]
    missed = heartbeat.missed(member["seen"], now)
    if member["lost"] is None and not missed:
        if area_match == "last_outside":
            return "suspicious", "Last reliable heartbeat was outside the trip area. Return is unconfirmed."
        if area_match == "outside":
            return "suspicious", f"{location_source} places this hiker outside the expected trip area."
        if area_match == "inside":
            return None, f"Recent heartbeat. {location_source} matches the expected trip area."
        return None, "Recent heartbeat."
    deadline = evidence["expectedUntil"]
    verified = verification["verificationResult"]
    if deadline is not None and now >= deadline:
        return "overdue", "The planned return-to-coverage time has passed."
    if age >= OVERDUE_AFTER:
        return "overdue", "Heartbeat overdue by the 30-minute silence threshold."
    if area_match in ("outside", "last_outside"):
        return "suspicious", f"{location_source} placed this hiker outside the expected trip area."
    if verified == "FALSE":
        return "suspicious", "Last mock location verification was outside the expected area."
    if availability["current"]:
        return "outage", "A simulated network outage affects the last known area."
    if deadline is not None and verified == "TRUE":
        return "expected", "Last verification matched a planned coverage gap."
    if verified == "PARTIAL":
        return "suspicious", "The location only partially matches the expected area."
    reason = (f"Missed {missed} scheduled heartbeat{'s' if missed != 1 else ''}."
              if missed else "A disconnect was reported.")
    if sample.get("battery") is not None and sample["battery"] <= 10:
        reason += " Last reported battery was low."
    if sample["signal"] in ("weak", "no_signal"):
        reason += " Last reported signal was weak or absent."
    return "suspicious", reason + " No known gap or outage explains the silence."


def evaluate(q, now, trip_area=None):
    heartbeat = Heartbeat.read(q)
    members = []
    for row in q("SELECT * FROM hike_members ORDER BY id").fetchall():
        member = dict(row)
        evidence = json.loads(member["evidence"])
        sample = json.loads(member["sample"])
        # Three simulated companions keep walking and checking in. A real phone
        # sample or a mock disconnect takes over that member's timeline.
        if (member["id"] in (demo_phone(3), demo_phone(6), demo_phone(7)) and sample["source"] == "fixture"
                and member["lost"] is None and member["seen"] < heartbeat.slot(now)):
            member["seen"] = heartbeat.slot(now)
            q("UPDATE hike_members SET seen=? WHERE id=?", (member["seen"], member["id"]))
        availability = evidence.get("availabilityResponse") or network_availability(evidence, now)
        verification = evidence.get("verificationResponse") or location_verification(evidence)
        max_age = heartbeat.interval + heartbeat.grace
        area_match = gps_area_match(sample.get("location"), trip_area, now, max_age)
        location_source = "Heartbeat GPS"
        last_outside = evidence.get("gpsOutsideAt")
        if area_match and last_outside and sample["location"]["observedAt"] < last_outside:
            area_match = None
        if area_match == "outside":
            evidence["gpsOutsideAt"] = sample["location"]["observedAt"]
        elif area_match == "inside":
            evidence.pop("gpsOutsideAt", None)
        if (trip_area is None and sample["source"] == "phone" and
                0 <= now - evidence["verifiedAt"] <= max_age and now - member["seen"] <= max_age):
            area_match = {"TRUE": "inside", "FALSE": "outside"}.get(verification["verificationResult"])
            location_source = "Mock location verification"
        if last_outside != evidence.get("gpsOutsideAt"):
            q("UPDATE hike_members SET evidence=? WHERE id=?", (json.dumps(evidence), member["id"]))
        if area_match is None and trip_area and last_outside:
            area_match = "last_outside"
        verdict, reason = classify(member, sample, evidence, availability, verification, now,
                                   heartbeat, area_match, location_source)
        active = verdict in ("suspicious", "overdue")
        incident = member["incident"]
        if active and incident is None:
            incident = str(uuid.uuid4())
            q("UPDATE hike_members SET incident=? WHERE id=?", (incident, member["id"]))
        elif not active and incident:
            incident = None
            q("UPDATE hike_members SET incident=NULL, claimed_by=NULL WHERE id=?", (member["id"],))
            member["claimed_by"] = None

        alerts = []
        if incident:
            prior = q("SELECT issued FROM hike_alerts WHERE incident=? AND stage='nudge'",
                      (incident,)).fetchone()
            start = prior["issued"] if prior else now
            for stage, delay, template in STAGES:
                if now < start + delay:
                    break
                text = template.format(name=member["name"])
                q("""INSERT INTO hike_alerts (incident,stage,member_id,issued,message)
                    VALUES (?,?,?,?,?) ON CONFLICT(incident,stage) DO NOTHING""",
                  (incident, stage, member["id"], start + delay, text))
                event = {"stage": stage, "issuedAt": start + delay, "message": text}
                if stage == "family_sms":
                    event["delivery"] = "not_sent"  # The backend sends no SMS; this step is only recorded.
                alerts.append(event)

        age = max(0, (now - member["seen"]) // MINUTE)
        badge = sample["signal"]
        group = "warn" if badge in ("weak", "no_signal") else "ok"
        if verdict:
            badge = "off_route" if area_match in ("outside", "last_outside") or verification["verificationResult"] == "FALSE" else "no_signal"
            group = "danger" if active else "warn"
        when = f"{age} min ago" if age else "Just now"
        members.append({
            "id": member["id"], "name": member["name"], "initials": member["initials"],
            "avatarStatus": group, "summaryGroup": group, "badgeVariant": badge,
            "badgeLabel": (verdict.title() if verdict else
                           sample.get("signalLabel") or SIGNAL_LABELS.get(sample["signal"])),
            "subtitle": f"{when} · {reason}", "lastSeenMinutes": age,
            "lastCheckInAt": member["seen"], "telemetry": sample, "verdict": verdict,
            "reason": reason, "incidentId": incident, "claimedBy": member["claimed_by"],
            "missedHeartbeats": heartbeat.missed(member["seen"], now),
            "lostAssessment": ("possibly_lost" if active else
                               "within_expected_area" if area_match == "inside" and not verdict else "unknown"),
            "alerts": alerts, "mockSignals": {"lossAt": member["lost"],
                "networkAvailability": availability, "locationVerification": verification,
                "expectedUntil": evidence["expectedUntil"]},
        })
    return members
