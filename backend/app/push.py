"""Push notifications through Expo.

The app registers its Expo push token after login (POST /me/push-token).
send() delivers messages to devices. What to send, and when, is decided in alerts.py.
"""
import logging
import re

import requests
from flask import Blueprint, g, jsonify, request
from werkzeug.exceptions import BadRequest

from .authentication import bearer_token, hash_token, login_required
from .db import db

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
EXPO_BATCH = 100  # Expo accepts at most 100 messages per request.
TOKEN_PATTERN = re.compile(r"Expo(nent)?PushToken\[[\w-]{1,150}\]")

push = Blueprint("push", __name__)
log = logging.getLogger(__name__)


def push_token():
    token = (request.get_json(silent=True) or {}).get("token")
    if not isinstance(token, str) or not TOKEN_PATTERN.fullmatch(token):
        raise BadRequest("Send the Expo push token, like ExponentPushToken[xxxx].")
    return token


@push.post("/me/push-token")
@login_required
def register_token():
    """Remember this device for the logged-in user. Logging out forgets it."""
    token = push_token()
    with db().transaction() as q:
        # A device belongs to whoever logged in on it last.
        q("DELETE FROM hike_push_tokens WHERE token=?", (token,))
        q("INSERT INTO hike_push_tokens (token, phone, session) VALUES (?,?,?)",
          (token, g.phone, hash_token(bearer_token())))
    return jsonify(registered=True)


@push.delete("/me/push-token")
@login_required
def remove_token():
    token = push_token()
    with db().transaction() as q:
        q("DELETE FROM hike_push_tokens WHERE token=? AND phone=?", (token, g.phone))
    return jsonify(registered=False)


def send(database, messages):
    """Send Expo push messages: [{"to": token, "title": ..., "body": ..., "data": {...}}].

    Best effort: a failed send is logged and not retried. Devices Expo no longer knows are forgotten.
    """
    unregistered = []
    for start in range(0, len(messages), EXPO_BATCH):
        batch = messages[start:start + EXPO_BATCH]
        try:
            tickets = requests.post(EXPO_PUSH_URL, json=batch, timeout=8).json()["data"]
        except (requests.RequestException, ValueError, KeyError, TypeError):
            log.exception("Could not send %d push messages through Expo", len(batch))
            continue
        # Expo answers with one ticket per message, in order.
        for message, ticket in zip(batch, tickets):
            if ticket.get("status") != "error":
                continue
            error = (ticket.get("details") or {}).get("error")
            if error == "DeviceNotRegistered":
                unregistered.append(message["to"])
            else:
                reason = TOKEN_PATTERN.sub("<token>", str(ticket.get("message")))  # Keep tokens out of logs.
                log.warning("Expo refused a push (%s): %s", error, reason)
    if unregistered:
        with database.transaction() as q:
            for token in unregistered:
                q("DELETE FROM hike_push_tokens WHERE token=?", (token,))
