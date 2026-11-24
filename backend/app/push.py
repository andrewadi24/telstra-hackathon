"""Push notifications through Expo.

The app registers its Expo push token after login. When an alert stage fires,
dispatch() sends one push per device: the nudge goes to the quiet hiker, the
group and guidance stages go to everyone else in the group. Each alert stage is
pushed once.
"""
import re

import requests
from flask import Blueprint, current_app, jsonify, request
from werkzeug.exceptions import BadRequest

from .authentication import bearer_token, current_phone, hash_token

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
EXPO_BATCH = 100  # Expo accepts at most 100 messages per request.
TOKEN_PATTERN = re.compile(r"Expo(nent)?PushToken\[[\w-]{1,150}\]")

push = Blueprint("push", __name__)


def push_token():
    token = (request.get_json(silent=True) or {}).get("token")
    if not isinstance(token, str) or not TOKEN_PATTERN.fullmatch(token):
        raise BadRequest("Send the Expo push token, like ExponentPushToken[xxxx].")
    return token


@push.post("/me/push-token")
def register_token():
    """Remember this device for the logged-in user. Logging out forgets it."""
    phone, token = current_phone(), push_token()
    with current_app.extensions["trip_store"].transaction() as q:
        # A device belongs to whoever logged in on it last.
        q("DELETE FROM hike_push_tokens WHERE token=?", (token,))
        q("INSERT INTO hike_push_tokens (token, phone, session) VALUES (?,?,?)",
          (token, phone, hash_token(bearer_token())))
    return jsonify(registered=True)


@push.delete("/me/push-token")
def remove_token():
    phone, token = current_phone(), push_token()
    with current_app.extensions["trip_store"].transaction() as q:
        q("DELETE FROM hike_push_tokens WHERE token=? AND phone=?", (token, phone))
    return jsonify(registered=False)


def notification(stage, name, group_name, message):
    """Title and body for one alert stage."""
    if stage == "nudge":
        return "Please check in", f"{group_name}: your group hasn't heard from you."
    if stage == "group":
        return f"{name} may need help", f"{group_name}: {name} has missed a check-in. Open the trip to follow up."
    return f"Still no word from {name}", message  # guidance


def dispatch(store, group_id):
    """Send the pushes for this group's alert stages that have not been pushed yet."""
    messages = []
    with store.transaction(group_id) as q:
        pending = q("""SELECT a.incident, a.stage, a.member_id, a.message, m.name FROM hike_alerts a
            JOIN hike_members m ON m.incident=a.incident
            LEFT JOIN hike_push_sent s ON s.incident=a.incident AND s.stage=a.stage
            WHERE a.stage IN ('nudge','group','guidance') AND s.incident IS NULL""").fetchall()
        if not pending:
            return
        group_name = q("SELECT name FROM hike_groups WHERE id=?", (group_id,)).fetchone()["name"]
        devices = q("""SELECT t.token, t.phone FROM hike_push_tokens t
            JOIN hike_group_memberships g ON g.member_id=t.phone WHERE g.group_id=?""", (group_id,)).fetchall()
        for alert in pending:
            # Reserve before the external call, so a retry never pushes the same alert twice.
            q("INSERT INTO hike_push_sent (incident, stage) VALUES (?,?)", (alert["incident"], alert["stage"]))
            title, body = notification(alert["stage"], alert["name"], group_name, alert["message"])
            to_hiker = alert["stage"] == "nudge"
            messages += [{
                "to": device["token"], "title": title, "body": body, "sound": "default", "priority": "high",
                "data": {"groupId": group_id, "incidentId": alert["incident"],
                         "stage": alert["stage"], "phone": alert["member_id"]},
            } for device in devices if (device["phone"] == alert["member_id"]) == to_hiker]

    unregistered = []
    for start in range(0, len(messages), EXPO_BATCH):
        batch = messages[start:start + EXPO_BATCH]
        try:
            tickets = requests.post(EXPO_PUSH_URL, json=batch, timeout=8).json()["data"]
        except (requests.RequestException, ValueError, KeyError, TypeError):
            continue  # Push is best effort; the app also shows alerts when it refreshes.
        # Expo answers with one ticket per message, in order.
        unregistered += [message["to"] for message, ticket in zip(batch, tickets)
                         if (ticket.get("details") or {}).get("error") == "DeviceNotRegistered"]
    if unregistered:
        with store.transaction() as q:
            for token in unregistered:
                q("DELETE FROM hike_push_tokens WHERE token=?", (token,))
