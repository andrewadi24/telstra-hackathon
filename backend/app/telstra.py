"""Telstra network events.

Telstra's loss-of-connectivity API calls our webhook when a subscribed phone
drops off the network. That is the only way the server can know a phone is
unreachable: a phone without a connection cannot tell us itself.

Not done yet: subscribing members' numbers with Telstra when a trip starts, and
matching Telstra's real callback format. Today the webhook is called by hand
(see loss_of_connectivity.py) or by the demo page.
"""
from flask import Blueprint, jsonify, request
from werkzeug.exceptions import BadRequest, Conflict, NotFound

from .authentication import json_body, normalize_phone
from .db import db, now_ms
from .status import trip_state

telstra = Blueprint("telstra", __name__)


@telstra.post("/webhooks/telstra_loss_of_connectivity")
def lost_connection():
    """Record that a member's phone lost connection.

    Called as .../telstra_loss_of_connectivity?group=<group id>&phone=<number>.
    The phone may also be sent in the JSON body. No login: Telstra is the caller.
    The member shows the issue "lost_connection" until their next check-in.
    """
    group_id = request.args.get("group", "")
    phone = request.args.get("phone") or json_body().get("phone")
    if not isinstance(phone, str):
        raise BadRequest("Say which phone lost connection: ?phone=<number>.")
    phone = normalize_phone(phone)
    with db().transaction() as q:
        group = q("SELECT * FROM trip_groups WHERE id=?", (group_id,)).fetchone()
        if not group:
            raise NotFound("Unknown group. Name the trip with ?group=<group id>.")
        if trip_state(group) != "in_progress":
            raise Conflict("The trip is not in progress.")
        # Repeated reports during the same loss keep the original start time.
        updated = q("""UPDATE trip_members
                       SET lost_connection_at = CASE
                           WHEN lost_connection_at >= last_check_in_at THEN lost_connection_at
                           ELSE ? END
                       WHERE group_id=? AND phone=?""", (now_ms(), group_id, phone))
        if updated.rowcount == 0:
            raise NotFound("That person is not in this group.")
    return jsonify(status="ok")
