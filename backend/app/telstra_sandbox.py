"""Opt-in requests to the scenario URLs copied from the TDEV sandbox."""
import uuid
from datetime import datetime
from urllib.parse import quote

import requests
from flask import current_app
from werkzeug.exceptions import BadGateway, ServiceUnavailable

# Fictional trip, device IDs and meeting point. Never send handset GPS to a mock.
AREA = {"areaType": "CIRCLE", "center": {"latitude": -37.14, "longitude": 142.52},
        "radius": 1000}
LOCALITY = {"suburb": "Halls Gap", "state": "VIC", "postcode": "3381"}


def msisdn(phone):
    """+61491570151 → 61491570151 (Telstra's subscription API wants no +)."""
    return phone.lstrip("+")


def call_sandbox(setting, method, **kwargs):
    url = current_app.config.get(setting)
    token = current_app.config.get("TELSTRA_SANDBOX_TOKEN")
    if not url or not token:
        raise ServiceUnavailable(f"Configure {setting} and TELSTRA_SANDBOX_TOKEN to use this sandbox operation.")
    correlation = str(uuid.uuid4())
    headers = {"Authorization": f"Bearer {token}", "Correlation-Id": correlation,
               "x-correlator": correlation, "Accept": "application/json",
               "Accept-Charset": "utf-8", "Content-Type": "application/json",
               "Content-Language": "en-au"}
    try:
        response = requests.request(method, url, headers=headers, timeout=8, **kwargs)
        response.raise_for_status()
        return response.json()
    except (requests.RequestException, ValueError) as exc:
        raise BadGateway("The Telstra sandbox request failed.") from exc


def read_signals(phone):
    status = call_sandbox("TELSTRA_AVAILABILITY_URL", "GET", params=LOCALITY)
    verify = call_sandbox("TELSTRA_VERIFICATION_URL", "POST",
                          json={"area": AREA, "device": {"phoneNumber": phone}})
    try:
        if not isinstance(status["current"], list) or verify["verificationResult"] not in ("TRUE", "FALSE", "PARTIAL"):
            raise ValueError
        observed = datetime.fromisoformat(verify["lastLocationTime"].replace("Z", "+00:00"))
        if observed.tzinfo is None:
            raise ValueError
    except (AttributeError, KeyError, TypeError, ValueError) as exc:
        raise BadGateway("Unexpected Telstra sandbox response shape.") from exc
    return {"currentOutage": bool(status["current"]), "verificationResult": verify["verificationResult"],
            "verifiedAt": int(observed.timestamp() * 1000),
            "availabilityResponse": status, "verificationResponse": verify}


def subscribe(phone, group_id):
    callback = current_app.config.get("TELSTRA_CALLBACK_URL")
    if not callback:
        raise ServiceUnavailable("Configure TELSTRA_CALLBACK_URL to register a reachable callback.")
    return call_sandbox("TELSTRA_SUBSCRIPTIONS_URL", "POST", json={
        "monitoringType": "LOSS_OF_CONNECTIVITY",
        "subscriptions": [{"msisdn": [msisdn(phone)],
                           "notificationDestination": f"{callback}?group={group_id}&phone={quote(phone)}"}],
    })
