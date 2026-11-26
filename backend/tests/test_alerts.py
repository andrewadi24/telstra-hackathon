"""Push alerts for members who cannot be reached, and the push-token routes."""
from unittest.mock import Mock

import pytest
import requests

from app.alerts import check_trips

ANDREW_DEVICE, SAM_DEVICE = "ExponentPushToken[andrew-1]", "ExponentPushToken[sam-1]"
WEBHOOK = "/api/webhooks/telstra_loss_of_connectivity"


@pytest.fixture
def expo(monkeypatch):
    """Stands in for Expo's push service. Collects what would have been sent."""
    sent = []

    def post(url, json, timeout):
        sent.extend(json)
        return Mock(json=lambda: {"data": [{"status": "ok"} for _ in json]})

    monkeypatch.setattr("app.push.requests.post", post)
    return sent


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
    monkeypatch.setattr("app.push.requests.post", lambda url, json, timeout: Mock(json=lambda: {"data": [ticket]}))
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
        return Mock(json=lambda: {"data": [{"status": "error", "details": {"error": "DeviceNotRegistered"}}]})

    monkeypatch.setattr("app.push.requests.post", post)
    sam_goes_quiet(trip, clock, minutes=6)
    check()
    with app.extensions["db"].transaction() as q:
        remaining = [row["phone"] for row in q("SELECT phone FROM hike_push_tokens").fetchall()]
    assert remaining == [trip.andrew]
