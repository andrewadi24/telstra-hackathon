"""Push alerts for members who cannot be reached, and the push-token routes."""
from datetime import UTC, datetime
from unittest.mock import Mock

import pytest
import requests

from app.alerts import check_trips, melbourne_time
from app.push import queue

ANDREW_DEVICE, SAM_DEVICE = "ExponentPushToken[andrew-1]", "ExponentPushToken[sam-1]"
WEBHOOK = "/api/webhooks/telstra_loss_of_connectivity"


@pytest.fixture
def expo(monkeypatch):
    """Stands in for Expo's push service. Collects what would have been sent."""
    sent = []

    def post(url, json, timeout):
        sent.extend(json)
        return answer([{"status": "ok"} for _ in json])

    monkeypatch.setattr("app.push.requests.post", post)
    return sent


def answer(data, status=200):
    """A reply from Expo."""
    return Mock(status_code=status, text="", json=lambda: {"data": data})


class FlakyExpo:
    """Expo with a script: set `failure`, `ticket` or `receipts` to change how it answers."""

    def __init__(self):
        self.attempts, self.accepted, self.asked = [], [], []
        self.failure = None  # An exception to raise, or an HTTP status to answer with.
        self.ticket = None  # A ticket to give instead of "ok".
        self.receipts = {}  # Receipt id -> receipt. A missing one is not ready.

    def post(self, url, json, timeout):
        if url.endswith("getReceipts"):
            self.asked.append(json["ids"])
            return answer({i: self.receipts[i] for i in json["ids"] if i in self.receipts})
        self.attempts.append([m["to"] for m in json])
        if isinstance(self.failure, Exception):
            raise self.failure
        if self.failure:
            return answer(None, self.failure)
        tickets = []
        for message in json:
            tickets.append(self.ticket or {"status": "ok", "id": f"ticket-{len(self.accepted) + 1}"})
            if not self.ticket:
                self.accepted.append(message)
        return answer(tickets)


@pytest.fixture
def flaky(monkeypatch):
    expo = FlakyExpo()
    monkeypatch.setattr("app.push.requests.post", expo.post)
    return expo


@pytest.fixture
def outbox(app):
    """outbox() lists the pushes still waiting to be sent or confirmed."""
    def rows():
        with app.extensions["db"].transaction() as q:
            return [dict(row) for row in q("SELECT * FROM push_outbox ORDER BY id").fetchall()]
    return rows


@pytest.fixture
def devices(client, trip):
    client.post("/api/me/push-token", headers=trip.andrew_auth, json={"token": ANDREW_DEVICE})
    client.post("/api/me/push-token", headers=trip.sam_auth, json={"token": SAM_DEVICE})


@pytest.fixture
def check(app, clock):
    """check() runs the alert timer once and returns the alerts it sent."""
    return lambda: check_trips(app.extensions["db"], clock.now)


def sam_goes_quiet(trip, clock, minutes):
    """Time passes with no check-in from Sam, while Andrew keeps checking in."""
    clock.forward(minutes=minutes)
    trip.check_in(trip.andrew_auth)


def test_push_token_routes(client, trip):
    url, body = "/api/me/push-token", {"token": SAM_DEVICE}
    assert client.post(url, json=body).status_code == 401
    assert client.post(url, headers=trip.sam_auth, json={"token": "nonsense"}).status_code == 400
    assert client.post(url, headers=trip.sam_auth, json=body).json == {"registered": True}
    assert client.delete(url, headers=trip.sam_auth, json=body).json == {"registered": False}


def test_nothing_is_sent_while_everyone_checks_in(check, devices, expo):
    assert check() == []
    assert expo == []


def test_a_missed_check_in_reminds_the_hiker_first(trip, clock, check, devices, expo):
    sam_goes_quiet(trip, clock, minutes=6)
    assert check() == [(trip.id, trip.sam, "reminder")]
    assert [(m["to"], m["title"]) for m in expo] == [(SAM_DEVICE, "Please check in")]
    assert expo[0]["channelId"] == "check-in-reminders"
    assert check() == []  # Not sent twice.


def test_two_minutes_later_the_group_is_told(trip, clock, check, devices, expo):
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    sam_goes_quiet(trip, clock, minutes=2)
    assert check() == [(trip.id, trip.sam, "group")]
    assert expo[1]["to"] == ANDREW_DEVICE
    assert expo[1]["title"] == "Sam Lee can't be reached"
    assert expo[1]["data"] == {"groupId": trip.id, "phone": trip.sam, "type": "group"}
    assert expo[1]["channelId"] == "group-alerts"

    sam_goes_quiet(trip, clock, minutes=10)
    assert check() == []  # Nothing more after the group alert.


def test_long_silence_alerts_only_the_leader_with_contact_details(client, trip, register, clock, check, devices, expo):
    _, priya_auth = register("0400 000 003", "Priya Nair")
    client.post("/api/groups/join", headers=priya_auth, json={"joinCode": trip.join_code})
    client.post("/api/me/push-token", headers=priya_auth, json={"token": "ExponentPushToken[priya-1]"})
    _, contact_auth = register("0400 000 004", "Taylor Lee")
    client.post("/api/me/push-token", headers=contact_auth, json={"token": "ExponentPushToken[contact-1]"})
    client.patch("/api/me", headers=trip.sam_auth, json={
        "emergencyContactName": "Taylor Lee", "emergencyContactPhone": "0400 000 004",
    })
    started = clock.now

    sam_goes_quiet(trip, clock, minutes=35)
    trip.check_in(priya_auth)
    # A queued sample moves the live deadline but Sam is still unreachable.
    trip.check_in(trip.sam_auth, observedAt=started + 8 * 60_000, sentAt=clock.now)
    clock.forward(seconds=29)
    assert check() == [(trip.id, trip.sam, "reminder"), (trip.id, trip.sam, "group")]
    assert all("Taylor Lee" not in message["body"] for message in expo)
    expo.clear()

    clock.forward(seconds=1)
    assert check() == [(trip.id, trip.sam, "leader_escalation")]
    [message] = expo
    assert message["to"] == ANDREW_DEVICE
    assert message["title"] == "Sam Lee is still unreachable"
    # The first missed deadline, 08:05:30 UTC, in Melbourne daylight time (UTC+11).
    assert message["body"].splitlines() == ["Blue Mountains", "Unreachable since 15 Jan 19:05 Melbourne time",
                                            "Emergency contact: Taylor Lee (+61400000004)"]
    assert message["data"] == {"groupId": trip.id, "phone": trip.sam, "type": "leader_escalation"}
    assert message["channelId"] == "group-alerts"
    trip.check_in(trip.sam_auth, observedAt=started + 10 * 60_000, sentAt=clock.now)
    assert check() == []
    assert len(expo) == 1


@pytest.mark.parametrize("utc, shown", [
    (datetime(2027, 6, 30, 20, 0, tzinfo=UTC), "01 Jul 06:00 Melbourne time"),  # Standard time, UTC+10.
    (datetime(2026, 12, 31, 20, 0, tzinfo=UTC), "01 Jan 07:00 Melbourne time"),  # Daylight saving, UTC+11.
])
def test_alert_times_follow_melbourne_daylight_saving(utc, shown):
    assert melbourne_time(int(utc.timestamp() * 1000)) == shown


def test_leader_escalation_waits_for_a_registered_device_and_handles_missing_contact(client, trip, clock, check, expo):
    sam_goes_quiet(trip, clock, minutes=36)
    assert check() == [(trip.id, trip.sam, "reminder"), (trip.id, trip.sam, "group")]
    assert expo == []

    client.post("/api/me/push-token", headers=trip.andrew_auth, json={"token": ANDREW_DEVICE})
    assert check() == [(trip.id, trip.sam, "leader_escalation")]
    [message] = expo
    assert message["to"] == ANDREW_DEVICE
    assert message["body"].endswith("Emergency contact: phone number not set")


def test_an_unreachable_leader_is_escalated_to_everyone_else(client, trip, register, clock, check, devices, flaky):
    priya_device = "ExponentPushToken[priya-1]"
    _, priya_auth = register("0400 000 003", "Priya Nair")
    client.post("/api/groups/join", headers=priya_auth, json={"joinCode": trip.join_code})
    client.post("/api/me/push-token", headers=priya_auth, json={"token": priya_device})
    client.patch("/api/me", headers=trip.andrew_auth, json={
        "emergencyContactName": "Taylor Lee", "emergencyContactPhone": "0400 000 004",
    })

    def andrew_goes_quiet(minutes):
        clock.forward(minutes=minutes)
        trip.check_in(trip.sam_auth)
        trip.check_in(priya_auth)

    andrew_goes_quiet(minutes=8)
    check()
    flaky.failure = 503  # The first attempt fails, so the retry must still want to reach the others.
    andrew_goes_quiet(minutes=28)
    assert check() == [(trip.id, trip.andrew, "leader_escalation")]
    flaky.failure = None
    clock.forward(seconds=15)
    assert check() == []

    escalations = [m for m in flaky.accepted if m["data"]["type"] == "leader_escalation"]
    assert sorted(m["to"] for m in escalations) == sorted([SAM_DEVICE, priya_device])
    for message in escalations:
        assert message["title"] == "Andrew Swasti is still unreachable"
        assert message["body"].endswith("Emergency contact: Taylor Lee (+61400000004)")
        assert message["data"] == {"groupId": trip.id, "phone": trip.andrew, "type": "leader_escalation"}


def test_an_unreachable_leaders_escalation_waits_for_someone_else_to_register(client, trip, clock, check, expo):
    client.post("/api/me/push-token", headers=trip.andrew_auth, json={"token": ANDREW_DEVICE})
    clock.forward(minutes=36)
    trip.check_in(trip.sam_auth)
    assert check() == [(trip.id, trip.andrew, "reminder"), (trip.id, trip.andrew, "group")]

    client.post("/api/me/push-token", headers=trip.sam_auth, json={"token": SAM_DEVICE})
    assert check() == [(trip.id, trip.andrew, "leader_escalation")]
    assert [m["to"] for m in expo if m["data"]["type"] == "leader_escalation"] == [SAM_DEVICE]


def test_leader_escalation_is_dropped_if_the_hiker_recovers_before_retry(trip, clock, check, devices, flaky, outbox):
    sam_goes_quiet(trip, clock, minutes=8)
    check()
    flaky.failure = 503
    sam_goes_quiet(trip, clock, minutes=28)
    assert check() == [(trip.id, trip.sam, "leader_escalation")]
    assert [row["type"] for row in outbox() if row["ticket_id"] is None] == ["leader_escalation"]

    trip.check_in(trip.sam_auth)
    flaky.failure = None
    clock.forward(seconds=15)
    assert check() == []
    assert all(message["data"]["type"] != "leader_escalation" for message in flaky.accepted)
    assert all(row["type"] != "leader_escalation" for row in outbox())


def test_network_loss_alone_can_trigger_leader_escalation(client, trip, clock, check, devices, expo):
    client.put(f"{trip.url}/check-in-interval", headers=trip.andrew_auth, json={"checkInMinutes": 60})
    clock.forward(seconds=1)
    client.post(f"{WEBHOOK}?group={trip.id}", json={"phone": trip.sam})
    assert check() == [(trip.id, trip.sam, "reminder")]

    clock.forward(minutes=29, seconds=59)
    assert check() == [(trip.id, trip.sam, "group")]
    assert trip.member(trip.sam)["issues"] == ["lost_connection"]
    clock.forward(seconds=1)
    assert check() == [(trip.id, trip.sam, "leader_escalation")]
    assert expo[-1]["to"] == ANDREW_DEVICE


def test_repeated_loss_report_keeps_the_original_leader_deadline(client, trip, clock, check, devices, expo):
    # Isolate the network reports from the separate missed-check-in deadline.
    client.put(f"{trip.url}/check-in-interval", headers=trip.andrew_auth, json={"checkInMinutes": 60})
    url = f"{WEBHOOK}?group={trip.id}"
    assert client.post(url, json={"phone": trip.sam}).status_code == 200
    check()
    clock.forward(minutes=2)
    check()
    clock.forward(minutes=27)
    assert client.post(url, json={"phone": trip.sam}).status_code == 200
    check()
    clock.forward(minutes=1)
    check()

    assert [(m["data"]["type"], m["to"]) for m in expo] == [
        ("reminder", SAM_DEVICE), ("group", ANDREW_DEVICE), ("leader_escalation", ANDREW_DEVICE),
    ]


def test_late_sample_does_not_postpone_the_two_minute_group_alert(trip, clock, check, devices, expo):
    start = clock.now
    sam_goes_quiet(trip, clock, minutes=6)  # First deadline was 5:30.
    check()
    clock.forward(minutes=1, seconds=30)
    # The sample moves the deadline to 7:00, which is still overdue.
    assert trip.check_in(trip.sam_auth, observedAt=start + 90_000, sentAt=clock.now).status_code == 200
    assert "missed_check_in" in trip.member(trip.sam)["issues"]
    check()
    assert [(m["data"]["type"], m["to"]) for m in expo] == [
        ("reminder", SAM_DEVICE), ("group", ANDREW_DEVICE),
    ]


def test_replacement_device_receives_escalation_refused_for_old_token(client, trip, clock, check, devices, flaky):
    sam_goes_quiet(trip, clock, minutes=8)
    check()
    sam_goes_quiet(trip, clock, minutes=28)
    flaky.ticket = {"status": "error", "details": {"error": "DeviceNotRegistered"}}
    assert check() == [(trip.id, trip.sam, "leader_escalation")]
    replacement = "ExponentPushToken[andrew-replacement]"
    response = client.post("/api/me/push-token", headers=trip.andrew_auth, json={"token": replacement})
    assert response.status_code == 200
    flaky.ticket = None
    clock.forward(seconds=15)
    check()
    check()
    assert [m["to"] for m in flaky.accepted if m["data"]["type"] == "leader_escalation"] == [replacement]


@pytest.mark.parametrize("second_device_confirmed", [False, True])
def test_replacement_depends_on_all_escalation_receipts(
    client, trip, clock, check, devices, flaky, outbox, second_device_confirmed
):
    url = "/api/me/push-token"
    second = "ExponentPushToken[andrew-second]"
    assert client.post(url, headers=trip.andrew_auth, json={"token": second}).status_code == 200
    sam_goes_quiet(trip, clock, minutes=36)
    check()
    escalation = {row["token"]: row["ticket_id"] for row in outbox() if row["type"] == "leader_escalation"}
    refused = {"status": "error", "details": {"error": "DeviceNotRegistered"}}
    flaky.receipts[escalation[ANDREW_DEVICE]] = refused
    flaky.receipts[escalation[second]] = {"status": "ok"} if second_device_confirmed else refused

    sam_goes_quiet(trip, clock, minutes=15)
    check()  # Inspect the original tickets.
    replacement = "ExponentPushToken[andrew-replacement]"
    assert client.post(url, headers=trip.andrew_auth, json={"token": replacement}).status_code == 200
    check()
    check()

    sent_to_replacement = [m["data"]["type"] for m in flaky.accepted if m["to"] == replacement]
    assert sent_to_replacement == ([] if second_device_confirmed else ["leader_escalation"])


def test_queued_direct_to_contact_pushes_from_the_previous_version_are_dropped(
    app, trip, client, clock, check, register, expo, outbox
):
    contact, auth = register("0400 000 004", "Taylor Lee")
    token = "ExponentPushToken[contact-1]"
    client.post("/api/me/push-token", headers=auth, json={"token": token})
    client.patch("/api/me", headers=trip.sam_auth, json={"emergencyContactPhone": contact})
    deadline = clock.now + 330_000
    sam_goes_quiet(trip, clock, minutes=36)
    with app.extensions["db"].transaction() as q:
        queue(q, (trip.id, trip.sam, "emergency_contact", deadline), contact,
              {"to": token, "data": {"type": "emergency_contact"}}, clock.now)

    check()
    assert expo == []
    assert outbox() == []


def test_a_new_problem_after_a_check_in_alerts_again(client, trip, clock, check, devices, expo):
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    trip.check_in(trip.sam_auth)  # Sam is back.
    assert check() == []

    clock.forward(seconds=10)
    client.post(f"{WEBHOOK}?group={trip.id}", json={"phone": trip.sam})  # Then Telstra reports him lost.
    assert check() == [(trip.id, trip.sam, "reminder")]


def test_late_check_ins_do_not_send_the_same_alerts_again(trip, clock, check, devices, expo):
    started = clock.now
    sam_goes_quiet(trip, clock, minutes=30)
    check()
    assert check() == []
    assert len(expo) == 2  # The reminder and the group alert.

    # Sam's queued check-ins arrive one by one, with the alert timer running in between.
    for minute in (8, 12, 16):
        trip.check_in(trip.sam_auth, observedAt=started + minute * 60_000, sentAt=clock.now)
        assert check() == [], minute
    assert len(expo) == 2

    trip.check_in(trip.sam_auth)  # The current one: Sam is back,
    sam_goes_quiet(trip, clock, minutes=6)
    assert check() == [(trip.id, trip.sam, "reminder")]  # so a new silence alerts again.


def test_low_battery_and_weak_signal_never_alert(trip, check, devices, expo):
    trip.check_in(trip.sam_auth, battery=3, signal="none")
    assert check() == []
    assert expo == []


def test_no_alerts_after_the_trip_ends(client, trip, clock, check, devices, expo):
    client.post(f"{trip.url}/end", headers=trip.andrew_auth)
    clock.forward(minutes=60)
    assert check() == []
    assert expo == []


def test_logging_out_stops_pushes_to_that_device(client, trip, clock, check, devices, expo):
    client.post("/api/auth/logout", headers=trip.sam_auth)
    sam_goes_quiet(trip, clock, minutes=6)
    assert check() == [(trip.id, trip.sam, "reminder")]  # Recorded...
    assert expo == []                                    # ...but there is no device to send it to.


def test_an_expired_login_gets_no_pushes(app, trip, clock, check, devices, expo):
    with app.extensions["db"].transaction() as q:
        q("UPDATE hike_sessions SET expires_at=? WHERE phone=?", (clock.now, trip.sam))
    sam_goes_quiet(trip, clock, minutes=6)
    assert check() == [(trip.id, trip.sam, "reminder")]
    assert expo == []


def test_a_refused_push_is_logged_without_the_token(trip, clock, check, devices, monkeypatch, caplog):
    ticket = {"status": "error", "message": f"{SAM_DEVICE} was refused", "details": {"error": "InvalidCredentials"}}
    monkeypatch.setattr("app.push.requests.post", lambda url, json, timeout: answer([ticket]))
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    assert "InvalidCredentials" in caplog.text
    assert SAM_DEVICE not in caplog.text


def test_a_failure_to_reach_expo_is_logged(trip, clock, check, devices, monkeypatch, caplog):
    def post(url, json, timeout):
        raise requests.ConnectionError("no network")

    monkeypatch.setattr("app.push.requests.post", post)
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    assert "Could not send 1 push messages through Expo" in caplog.text


def test_devices_expo_no_longer_knows_are_forgotten(app, trip, clock, check, devices, monkeypatch):
    def post(url, json, timeout):
        return answer([{"status": "error", "details": {"error": "DeviceNotRegistered"}}])

    monkeypatch.setattr("app.push.requests.post", post)
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    with app.extensions["db"].transaction() as q:
        remaining = [row["phone"] for row in q("SELECT phone FROM hike_push_tokens").fetchall()]
    assert remaining == [trip.andrew]


# Retries

def test_a_push_that_fails_is_sent_again_until_it_gets_through(trip, clock, check, devices, flaky, outbox):
    flaky.failure = requests.ConnectionError("no network")
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    check()  # Too soon for another attempt.
    assert len(flaky.attempts) == 1

    flaky.failure = None
    clock.forward(seconds=15)
    assert check() == []  # No new alert: the same one, delivered this time.
    assert [(m["to"], m["title"]) for m in flaky.accepted] == [(SAM_DEVICE, "Please check in")]
    clock.forward(seconds=30)
    check()
    assert len(flaky.accepted) == 1


def test_the_pause_between_attempts_doubles_up_to_five_minutes(client, trip, clock, check, flaky):
    client.post("/api/me/push-token", headers=trip.sam_auth, json={"token": SAM_DEVICE})
    flaky.failure = 503
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    for pause in (15, 30, 60, 120, 240, 300, 300):
        before = len(flaky.attempts)
        clock.forward(seconds=pause - 1)
        trip.check_in(trip.andrew_auth)  # Only Sam is quiet, so only Sam's reminder is being sent.
        check()
        assert len(flaky.attempts) == before, pause
        clock.forward(seconds=1)
        check()
        assert len(flaky.attempts) == before + 1, pause


@pytest.mark.parametrize("failure", [429, 500, requests.Timeout("slow")])
def test_failures_that_can_pass_are_retried(trip, clock, check, devices, flaky, outbox, failure):
    flaky.failure = failure
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    assert len(outbox()) == 1


def test_a_refused_request_is_not_retried(trip, clock, check, devices, flaky, outbox, caplog):
    flaky.failure = 400
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    assert outbox() == []
    assert "Dropped: HTTP 400" in caplog.text


def test_a_rate_limited_message_is_retried(trip, clock, check, devices, flaky):
    flaky.ticket = {"status": "error", "details": {"error": "MessageRateExceeded"}}
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    flaky.ticket = None
    clock.forward(seconds=15)
    check()
    assert [m["to"] for m in flaky.accepted] == [SAM_DEVICE]


@pytest.mark.parametrize("change", ["checks in", "trip ends", "logs out", "is removed"])
def test_a_retry_is_dropped_once_it_no_longer_applies(client, trip, clock, check, devices, flaky, outbox,
                                                      change):
    flaky.failure = 503
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    if change == "checks in":
        trip.check_in(trip.sam_auth)
    elif change == "trip ends":
        client.post(f"{trip.url}/end", headers=trip.andrew_auth)
    elif change == "logs out":
        client.post("/api/auth/logout", headers=trip.sam_auth)
    else:
        client.delete(f"{trip.url}/members/{trip.sam}", headers=trip.andrew_auth)
    flaky.failure = None
    clock.forward(seconds=15)
    check()
    assert flaky.accepted == []
    assert outbox() == []


def test_a_late_check_in_keeps_the_retry_waiting(trip, clock, check, devices, flaky):
    started = clock.now
    flaky.failure = 503
    sam_goes_quiet(trip, clock, minutes=20)
    check()
    trip.check_in(trip.sam_auth, observedAt=started + 8 * 60_000, sentAt=clock.now)
    flaky.failure = None
    clock.forward(seconds=15)
    check()
    assert sorted(m["to"] for m in flaky.accepted) == [ANDREW_DEVICE, SAM_DEVICE]


def test_retrying_stops_after_six_hours(trip, clock, check, devices, flaky, outbox, caplog):
    flaky.failure = 503
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    sam_goes_quiet(trip, clock, minutes=6 * 60 + 1)
    check()
    assert not [row for row in outbox() if row["type"] == "reminder"]
    assert "Gave up on a reminder push" in caplog.text


def test_deleting_the_group_clears_its_waiting_pushes(client, trip, clock, check, devices, flaky, outbox):
    flaky.failure = 503
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    client.delete(trip.url, headers=trip.andrew_auth)
    assert outbox() == []


# Receipts

@pytest.fixture
def accepted(trip, clock, check, devices, flaky):
    """Sam's reminder, accepted by Expo as ticket-1."""
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    assert len(flaky.accepted) == 1


def wait_for_receipts(trip, clock, check):
    """15 minutes pass. Sam stays quiet, so only count what happens to ticket-1."""
    sam_goes_quiet(trip, clock, minutes=15)
    check()


def test_the_receipt_is_asked_for_after_15_minutes(trip, clock, check, accepted, flaky, outbox):
    sam_goes_quiet(trip, clock, minutes=14)
    check()
    assert not any("ticket-1" in ids for ids in flaky.asked)
    flaky.receipts["ticket-1"] = {"status": "ok"}
    sam_goes_quiet(trip, clock, minutes=1)
    check()
    assert any("ticket-1" in ids for ids in flaky.asked)
    assert "ticket-1" not in [row["ticket_id"] for row in outbox()]


def test_a_receipt_that_is_not_ready_is_asked_for_again_for_a_day(trip, clock, check, accepted, flaky, outbox):
    wait_for_receipts(trip, clock, check)
    wait_for_receipts(trip, clock, check)
    assert sum("ticket-1" in ids for ids in flaky.asked) == 2
    sam_goes_quiet(trip, clock, minutes=24 * 60)
    check()
    assert "ticket-1" not in [row["ticket_id"] for row in outbox()]


def test_a_receipt_for_an_unknown_device_forgets_it(app, trip, clock, check, accepted, flaky):
    flaky.receipts["ticket-1"] = {"status": "error", "details": {"error": "DeviceNotRegistered"}}
    wait_for_receipts(trip, clock, check)
    with app.extensions["db"].transaction() as q:
        assert [r["token"] for r in q("SELECT token FROM hike_push_tokens").fetchall()] == [ANDREW_DEVICE]


def test_a_bad_credentials_receipt_is_logged(trip, clock, check, accepted, flaky, caplog):
    flaky.receipts["ticket-1"] = {"status": "error", "message": f"{SAM_DEVICE} failed",
                                  "details": {"error": "InvalidCredentials"}}
    wait_for_receipts(trip, clock, check)
    assert "InvalidCredentials" in caplog.text
    assert SAM_DEVICE not in caplog.text


def test_a_rate_limited_receipt_sends_the_message_again(trip, clock, check, accepted, flaky):
    flaky.receipts["ticket-1"] = {"status": "error", "details": {"error": "MessageRateExceeded"}}
    wait_for_receipts(trip, clock, check)
    sam_goes_quiet(trip, clock, minutes=1)
    check()
    reminders = [m for m in flaky.accepted if m["title"] == "Please check in"]
    assert len(reminders) == 2
