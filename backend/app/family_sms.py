"""Dispatch an opted-in demo SMS once. Local incidents otherwise use the SMS log."""
import requests

from .trip_store import DEMO_GROUP_ID


def dispatch(store, config, group_id=DEMO_GROUP_ID):
    sid = config.get("TWILIO_ACCOUNT_SID")
    token = config.get("TWILIO_AUTH_TOKEN")
    sender = config.get("TWILIO_FROM_NUMBER")
    contacts = config.get("TRIP_FAMILY_NUMBERS", {})
    if not (sid and token and sender and any(contacts.values())):
        return
    with store.transaction(group_id) as q:
        rows = q("""SELECT a.incident,a.member_id,a.message FROM hike_alerts a
            JOIN hike_members m ON m.incident=a.incident
            LEFT JOIN hike_sms_delivery d ON d.incident=a.incident
            WHERE a.stage='family_sms' AND d.incident IS NULL""").fetchall()
        jobs = []
        for row in rows:
            recipient = contacts.get(row["member_id"])
            if recipient:
                # Reserve before the external call. An ambiguous network outcome
                # requires manual inspection rather than sending a duplicate SMS.
                q("INSERT INTO hike_sms_delivery (incident,state) VALUES (?,?)",
                  (row["incident"], "attempting"))
                jobs.append((row["incident"], recipient, row["message"]))
    for incident, recipient, message in jobs:
        try:
            response = requests.post(
                f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json",
                auth=(sid, token), timeout=8,
                data={"To": recipient, "From": sender, "Body": message},
            )
            state = "accepted" if response.status_code == 201 else "failed"
        except requests.RequestException:
            state = "unconfirmed"
        with store.transaction(group_id) as q:
            q("UPDATE hike_sms_delivery SET state=? WHERE incident=?", (state, incident))

