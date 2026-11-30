"""Telstra's IoT Network Availability API: outages and planned work for one suburb.

The app asks this server instead of Telstra, so the client secret never leaves it.
Answers are kept for a few minutes. This only informs the map: it does not change
anyone's status or alerts.
"""
import json
import re
import threading
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo

import requests
from flask import Blueprint, current_app, jsonify, request
from werkzeug.exceptions import BadGateway, BadRequest, ServiceUnavailable

from .authentication import login_required
from .db import now_ms

network_availability = Blueprint("network_availability", __name__)

STATES = ("QLD", "NSW", "ACT", "VIC", "TAS", "SA", "WA", "NT", "NAT", "INT", "OT")
SCOPE = "iot-naap-network-availability:read"
CACHE_MS = 5 * 60_000
CACHE_LIMIT = 500           # Suburbs remembered before starting over.
TOKEN_MARGIN_MS = 60_000    # Replace a token this long before it expires.
TIMEOUT_SECONDS = 4         # Per Telstra request. The app gives up after 8 seconds.
MAX_AREA_CHARS = 200_000    # A larger outline is dropped, and the app shades the suburb instead.
# Requests to Telstra in progress at once. A slow Telstra must not tie up the server's threads,
# which also receive check-ins.
UPSTREAM_SLOTS = 3


class State:
    """What one server process remembers between requests."""

    def __init__(self):
        self.slots = threading.BoundedSemaphore(UPSTREAM_SLOTS)
        self.reports = {}    # (suburb, state, postcode) -> report
        self.token = None    # (access token, expiry in ms)


def remembered():
    return current_app.extensions.setdefault("network_availability", State())


@network_availability.get("/network-availability")
@login_required
def suburb_availability():
    suburb = " ".join(request.args.get("suburb", "").split())
    state = request.args.get("state", "").strip().upper()
    postcode = request.args.get("postcode", "").strip()
    if not suburb or len(suburb) > 80:
        raise BadRequest("Say which suburb: ?suburb=<name>, at most 80 characters.")
    if state not in STATES:
        raise BadRequest("state must be one of " + ", ".join(STATES) + ".")
    if not re.fullmatch(r"[0-9]{4}", postcode):
        raise BadRequest("postcode must be four digits.")
    if not (current_app.config["TELSTRA_CLIENT_ID"] and current_app.config["TELSTRA_CLIENT_SECRET"]):
        raise ServiceUnavailable("Telstra network availability is not configured.")

    memory = remembered()
    key = (suburb.upper(), state, postcode)
    report = memory.reports.get(key)
    if report and now_ms() - report["checkedAt"] < CACHE_MS:
        return jsonify(report)

    if not memory.slots.acquire(blocking=False):
        raise ServiceUnavailable("Busy checking other suburbs. Try again shortly.")
    try:
        answer = ask_telstra(memory, {"suburb": suburb, "state": state, "postcode": postcode})
    finally:
        memory.slots.release()

    report = {"suburb": suburb, "state": state, "postcode": postcode, "checkedAt": now_ms(),
              "current": events(answer, "current"), "upcoming": events(answer, "near_future"),
              "scheduled": events(answer, "far_future")}
    if len(memory.reports) >= CACHE_LIMIT:
        memory.reports.clear()
    memory.reports[key] = report
    return jsonify(report)


def ask_telstra(memory, params):
    """Telstra's answer for one suburb, as parsed JSON. Raises a 502 or 503 if there is none."""
    try:
        response = get_status(memory, params)
        if response.status_code == 401:  # The token was revoked early. Get a new one, once.
            memory.token = None
            response = get_status(memory, params)
    except requests.exceptions.RequestException:
        raise BadGateway("Failed to connect to Telstra API.")
    if response.status_code == 429:
        raise ServiceUnavailable("Telstra is limiting requests. Try again shortly.")
    if response.status_code != 200:
        # Never pass Telstra's 401 on: the app would take it as its own login ending.
        current_app.logger.warning("Telstra network availability answered %s %s",
                                   response.status_code, error_codes(response))
        raise BadGateway(f"Telstra refused the network check ({response.status_code}).")
    try:
        return response.json()
    except ValueError:
        raise BadGateway("Telstra returned an invalid network response.")


def get_status(memory, params):
    headers = {
        "Authorization": f"Bearer {access_token(memory)}",
        "Accept": "application/json",
        "Accept-Charset": "utf-8",
        "Content-Type": "application/json",
        "Content-Language": "en-au",
        "Correlation-Id": str(uuid.uuid4()),
    }
    return requests.get(current_app.config["TELSTRA_NETWORK_AVAILABILITY_URL"],
                        headers=headers, params=params, timeout=TIMEOUT_SECONDS)


def access_token(memory):
    if memory.token and now_ms() < memory.token[1]:
        return memory.token[0]
    response = requests.post(current_app.config["TELSTRA_TOKEN_URL"], data={
        "client_id": current_app.config["TELSTRA_CLIENT_ID"],
        "client_secret": current_app.config["TELSTRA_CLIENT_SECRET"],
        "grant_type": "client_credentials",
        "scope": SCOPE,
    }, timeout=TIMEOUT_SECONDS)
    try:
        body = response.json() if response.status_code == 200 else {}
        token = body["access_token"]
        lifetime_ms = int(body.get("expires_in", 0)) * 1000
    except (ValueError, KeyError, TypeError, AttributeError):
        # Only the status is logged: the reply to a login must not end up in the logs.
        current_app.logger.warning("Telstra token request answered %s", response.status_code)
        raise BadGateway("Telstra did not accept the server's login.")
    memory.token = (token, now_ms() + lifetime_ms - TOKEN_MARGIN_MS)
    return token


def error_codes(response):
    """The machine-readable codes in a Telstra error reply, for the log."""
    try:
        return [error.get("code") for error in response.json()["errors"]]
    except (ValueError, KeyError, TypeError, AttributeError):
        return []


def events(answer, name):
    """One of Telstra's event lists in the app's shape. An unreadable answer is a 502.

    A missing list must never be read as "no outages".
    """
    items = answer.get(name) if isinstance(answer, dict) else None
    if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
        raise BadGateway("Telstra returned an invalid network response.")
    return [{
        "startsAt": timestamp_ms(item.get("start_timestamp")),
        "endsAt": timestamp_ms(item.get("end_timestamp")),
        "planned": item.get("is_planned") is True,
        "technology": text(item.get("technology")),
        "cause": text(item.get("root_cause")),
        "description": text(item.get("description")),
        "area": multipolygon(item.get("affected_area")),
    } for item in items]


def text(value):
    return value if isinstance(value, str) else None


def timestamp_ms(value):
    """"2025-10-01 08:00:00 Australia/Melbourne" in Unix milliseconds, or None."""
    try:
        date, time, zone = value.split()
        local = datetime.strptime(f"{date} {time}", "%Y-%m-%d %H:%M:%S")
        return int(local.replace(tzinfo=ZoneInfo(zone)).timestamp() * 1000)
    except (AttributeError, ValueError, KeyError, OSError):
        return None


def multipolygon(wkt):
    """A WKT MULTIPOLYGON as GeoJSON MultiPolygon coordinates, or None if it cannot be read."""
    if not isinstance(wkt, str) or len(wkt) > MAX_AREA_CHARS:
        return None
    match = re.fullmatch(r"\s*MULTIPOLYGON\s*(\(.*\))\s*", wkt, re.IGNORECASE | re.DOTALL)
    if not match:
        return None
    number = r"(-?[0-9]+(?:\.[0-9]+)?)"
    pairs = re.sub(rf"{number}\s+{number}", r"[\1,\2]", match[1])
    try:
        polygons = json.loads(pairs.replace("(", "[").replace(")", "]"))
        return polygons if valid_polygons(polygons) else None
    except (ValueError, TypeError, RecursionError):
        return None


def valid_polygons(polygons):
    def valid_point(point):
        return (isinstance(point, list) and len(point) == 2
                and all(isinstance(n, (int, float)) for n in point)
                and -180 <= point[0] <= 180 and -90 <= point[1] <= 90)

    def valid_ring(ring):
        return isinstance(ring, list) and len(ring) >= 4 and all(map(valid_point, ring))

    return bool(polygons) and all(
        isinstance(rings, list) and rings and all(map(valid_ring, rings)) for rings in polygons
    )
