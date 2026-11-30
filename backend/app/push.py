"""Push notifications through Expo.

The app registers its Expo push token after login (POST /me/push-token).
What to send, and when, is decided in alerts.py. This file delivers it:

- queue() saves a message in push_outbox, in the same transaction that records the
  alert, so neither can be saved without the other, and it survives a restart.
- deliver() sends what is due. If Expo cannot be reached, is rate limiting or has a
  server error, the message is sent again after a pause that doubles each time.
- check_receipts() asks Expo 15 minutes later whether the push got through to Google
  or Apple. Some faults, such as bad FCM credentials, only show up here.

A push can arrive twice (Expo took it but its answer was lost). For a safety alert
that is better than not arriving.
"""
import json
import logging
import re

import requests
from flask import Blueprint, g, jsonify, request
from werkzeug.exceptions import BadRequest

from .authentication import bearer_token, hash_token, login_required
from .db import db
from .status import MINUTE

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts"
EXPO_BATCH = 100  # Expo accepts at most 100 messages per request,
RECEIPT_BATCH = 300  # and at most 1000 receipt ids.
FIRST_PAUSE = 15_000  # Milliseconds before the second attempt.
LONGEST_PAUSE = 5 * MINUTE
GIVE_UP_AFTER = 6 * 60 * MINUTE
RECEIPT_DELAY = 15 * MINUTE  # Expo's advice. Also the wait before asking again.
RECEIPT_LIFETIME = 24 * 60 * MINUTE  # Expo deletes receipts after a day.
TOKEN_PATTERN = re.compile(r"Expo(nent)?PushToken\[[\w-]{1,150}\]")
LEADER_ESCALATION = "leader_escalation"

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


def queue(q, alert, recipient, message, now):
    """Save a message to be sent. `alert` is (group id, member phone, type, problem since).

    The message is Expo's: {"to": token, "title": ..., "body": ..., "data": {...}}.
    """
    q("""INSERT INTO push_outbox
         (group_id, phone, type, problem_since, recipient, token, message, created_at, next_attempt_at)
         VALUES (?,?,?,?,?,?,?,?,?)""", (*alert, recipient, message["to"], json.dumps(message), now, now))


def allow_escalation_on_replacement(q, alert):
    """Reopen an escalation if its devices were unavailable and no delivery is outstanding."""
    updated = q("""UPDATE trip_alerts SET delivery_state=NULL
                   WHERE (group_id, phone, type, problem_since) = (?, ?, ?, ?)
                   AND delivery_state='device_unavailable'
                   AND NOT EXISTS (
                       SELECT 1 FROM push_outbox
                       WHERE (group_id, phone, type, problem_since) = (?, ?, ?, ?)
                   )""", (*alert, *alert))
    return updated.rowcount == 1


def record_escalation_delivery(q, row, state):
    if row["type"] != LEADER_ESCALATION:
        return
    # The alert's key can move after a late check-in while the Expo request is in flight.
    q("""UPDATE trip_alerts SET delivery_state=?
         WHERE (group_id, phone, type, problem_since) = (
             SELECT group_id, phone, type, problem_since FROM push_outbox WHERE id=?
         ) AND delivery_state IS NOT 'confirmed'""", (state, row["id"]))


def deliver(database, now, still_wanted):
    """Send the messages that are due. still_wanted(q, row, now) says whether one should still go."""
    due = []
    with database.transaction() as q:
        rows = q("SELECT * FROM push_outbox WHERE ticket_id IS NULL AND next_attempt_at<=? ORDER BY id",
                 (now,)).fetchall()
        for row in rows:
            if not still_wanted(q, row, now):
                forget(q, row)
            elif now - row["created_at"] > GIVE_UP_AFTER:
                log.error("Gave up on a %s push after %d attempts", row["type"], row["attempts"])
                forget(q, row)
            else:
                # Book the next attempt before sending, so a crash or a second worker cannot lose
                # the message or send it twice at once. Success changes this below.
                q("UPDATE push_outbox SET attempts=attempts+1, next_attempt_at=? WHERE id=?",
                  (now + pause(row["attempts"]), row["id"]))
                due.append(row)

    for batch in batches(due, EXPO_BATCH):
        try:
            tickets = ask_expo(EXPO_PUSH_URL, [json.loads(row["message"]) for row in batch], list)
        except ExpoError as error:
            log.warning("Could not send %d push messages through Expo. %s: %s", len(batch),
                        "Will try again" if error.retry else "Dropped", error)
            if not error.retry:
                with database.transaction() as q:
                    for row in batch:
                        forget(q, row)
            continue
        # Expo answers with one ticket per message, in order.
        with database.transaction() as q:
            for row, ticket in zip(batch, tickets):
                if ticket.get("status") == "ok" and ticket.get("id"):
                    q("UPDATE push_outbox SET ticket_id=?, next_attempt_at=? WHERE id=?",
                      (ticket["id"], now + RECEIPT_DELAY, row["id"]))
                elif ticket.get("status") == "ok":
                    record_escalation_delivery(q, row, "confirmed")
                    forget(q, row)  # No id, so there is no receipt to ask for.
                elif error_code(ticket) != "MessageRateExceeded":  # That one waits for its next attempt.
                    refused(q, row, ticket)


def check_receipts(database, now):
    """Ask Expo what became of the messages it accepted a while ago."""
    with database.transaction() as q:
        q("DELETE FROM push_outbox WHERE ticket_id IS NOT NULL AND created_at<?", (now - RECEIPT_LIFETIME,))
        due = q("SELECT * FROM push_outbox WHERE ticket_id IS NOT NULL AND next_attempt_at<=? ORDER BY id",
                (now,)).fetchall()
        for row in due:
            q("UPDATE push_outbox SET next_attempt_at=? WHERE id=?", (now + RECEIPT_DELAY, row["id"]))

    for batch in batches(due, RECEIPT_BATCH):
        try:
            receipts = ask_expo(EXPO_RECEIPTS_URL, {"ids": [row["ticket_id"] for row in batch]}, dict)
        except ExpoError as error:
            log.warning("Could not get %d push receipts from Expo: %s", len(batch), error)
            continue
        with database.transaction() as q:
            for row in batch:
                receipt = receipts.get(row["ticket_id"])
                if receipt is None:
                    continue  # Not ready yet. Asked again later.
                if receipt.get("status") == "ok":
                    record_escalation_delivery(q, row, "confirmed")
                    forget(q, row)
                elif error_code(receipt) == "MessageRateExceeded":
                    q("UPDATE push_outbox SET ticket_id=NULL, next_attempt_at=? WHERE id=?",
                      (now + pause(row["attempts"]), row["id"]))
                else:
                    refused(q, row, receipt)


class ExpoError(Exception):
    """A request to Expo failed as a whole. `retry` says whether trying again can help."""

    def __init__(self, reason, retry):
        super().__init__(redact(reason))
        self.retry = retry


def ask_expo(url, body, expected):
    """The "data" of Expo's answer, which must be of the type `expected`."""
    try:
        response = requests.post(url, json=body, timeout=8)
        status = response.status_code
        if status != 200:
            # Expo's advice: rate limits and server errors pass, other refusals do not.
            raise ExpoError(f"HTTP {status} {response.text[:300]}", status == 429 or status >= 500)
        data = response.json()["data"]
    except (requests.RequestException, ValueError, KeyError, TypeError) as error:
        raise ExpoError(f"{type(error).__name__}: {error}", retry=True) from None
    if not isinstance(data, expected):
        raise ExpoError("Unexpected answer", retry=True)
    return data


def pause(attempts):
    """How long to wait after a failed attempt, when `attempts` were made before it."""
    return min(FIRST_PAUSE * 2 ** attempts, LONGEST_PAUSE)


def batches(items, size):
    return [items[start:start + size] for start in range(0, len(items), size)]


def redact(text):
    return TOKEN_PATTERN.sub("<token>", str(text))  # Keep tokens out of logs.


def error_code(answer):
    return (answer.get("details") or {}).get("error")


def forget(q, row):
    q("DELETE FROM push_outbox WHERE id=?", (row["id"],))


def refused(q, row, answer):
    """Expo, Google or Apple will not deliver this message, now or later."""
    if error_code(answer) == "DeviceNotRegistered":
        q("DELETE FROM hike_push_tokens WHERE token=? AND phone=?", (row["token"], row["recipient"]))
        record_escalation_delivery(q, row, "device_unavailable")
    else:
        log.warning("Expo refused a push (%s): %s", error_code(answer), redact(answer.get("message")))
    forget(q, row)
