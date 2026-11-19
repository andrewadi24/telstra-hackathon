"""Local Telstra fixtures for one fictional trip. No gateway calls or credentials."""
import uuid
from datetime import datetime, timezone


def initial_evidence(member, seen):
    return {
        "verificationResult": "FALSE" if member == "1" else "TRUE",
        "currentOutage": member == "2",
        "expectedUntil": seen + 15 * 60_000 if member == "5" else None,
        "verifiedAt": seen,
    }


def network_availability(evidence, now):
    current = []
    if evidence["currentOutage"]:
        current.append({"suburb": "HALLS GAP", "state": "VIC", "postcode": "3381",
                        "is_planned": False, "description": "Simulated mobile network outage"})
    return {"correlation-id": str(uuid.uuid4()), "status": 200, "timeStamp": now,
            "past": [], "current": current, "near_future": [], "far_future": []}


def location_verification(evidence):
    observed = datetime.fromtimestamp(evidence["verifiedAt"] / 1000, timezone.utc)
    result = {"verificationResult": evidence["verificationResult"],
              "lastLocationTime": observed.isoformat()}
    if result["verificationResult"] == "PARTIAL":
        result["matchRate"] = 50
    return result
