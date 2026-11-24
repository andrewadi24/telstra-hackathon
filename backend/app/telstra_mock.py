"""Local Telstra fixtures for one fictional trip. No gateway calls or credentials."""
import uuid
from datetime import datetime, timezone


def demo_phone(n):
    """Demo hiker n (1–7) uses Telstra sandbox number +6149157015n."""
    return f"+6149157015{n}"


def initial_evidence(phone, seen):
    return {
        "verificationResult": "FALSE" if phone == demo_phone(1) else "TRUE",
        "currentOutage": phone == demo_phone(2),
        "expectedUntil": seen + 15 * 60_000 if phone == demo_phone(5) else None,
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
