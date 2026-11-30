"""After the server was down: no burst of false alerts, and real silences still get through."""
from unittest.mock import Mock

import pytest

from app import alerts
from app.alerts import check_trips, excuse_downtime

WEBHOOK = "/api/webhooks/telstra_loss_of_connectivity"
MINUTE = 60_000


@pytest.fixture
def check(app, clock):
    """check() runs the alert timer once and returns the alerts it raised."""
    return lambda: check_trips(app.extensions["db"], clock.now)


@pytest.fixture
def restart(app, clock):
    """restart(minutes) takes the server down for that long, then starts it again."""
    def down_for(minutes=0, seconds=0):
        clock.forward(minutes=minutes, seconds=seconds)
        return excuse_downtime(app.extensions["db"], clock.now)
    return down_for


@pytest.fixture
def running(trip, clock, check):
    """The trip one minute in: everyone has checked in and the timer has run."""
    clock.forward(minutes=1)
    trip.check_in(trip.andrew_auth)
    trip.check_in(trip.sam_auth)
    check()
    return trip


def reminders(trip, *phones):
    return [(trip.id, phone, "reminder") for phone in phones]


def test_nobody_is_flagged_straight_after_an_outage(running, clock, check, restart):
    assert restart(minutes=20) == 2
    assert check() == []
    assert [m["status"] for m in running.screen()["members"]] == ["ok", "ok"]
    clock.forward(minutes=2)  # The last moment of the grace.
    assert check() == []


def test_those_still_silent_after_the_grace_are_alerted(running, clock, check, restart):
    restart(minutes=20)
    clock.forward(seconds=30)
    running.check_in(running.andrew_auth)  # Andrew's phone gets through. Sam's does not.
    clock.forward(seconds=91)
    assert check() == reminders(running, running.sam)
    assert running.member(running.sam)["issues"] == ["missed_check_in"]
    clock.forward(minutes=2)
    assert check() == [(running.id, running.sam, "group")]


def test_queued_check_ins_arriving_during_the_grace_raise_nothing(running, clock, check, restart):
    went_down = clock.now
    restart(minutes=20)
    for minute in (4, 8, 12, 16, 20):
        running.check_in(running.sam_auth, observedAt=went_down + minute * MINUTE, sentAt=clock.now)
        running.check_in(running.andrew_auth, observedAt=went_down + minute * MINUTE, sentAt=clock.now)
        assert check() == [], minute
    clock.forward(minutes=3)
    assert check() == []


def test_a_check_in_due_just_after_the_start_is_covered_too(running, clock, check, restart):
    assert restart(minutes=5) == 2  # Due 30 seconds after the server is back.
    clock.forward(seconds=31)
    assert check() == []


def test_a_silence_from_before_the_outage_is_alerted_at_once(running, clock, check, restart):
    clock.forward(minutes=6)
    running.check_in(running.andrew_auth)
    assert check() == reminders(running, running.sam)  # Sam was already overdue.
    assert restart(minutes=3) == 0
    assert check() == [(running.id, running.sam, "group")]
    assert running.member(running.sam)["issues"] == ["missed_check_in"]


def test_restart_preserves_an_overdue_incident_when_a_late_heartbeat_moved_its_deadline(
    client, trip, clock, check, restart, monkeypatch
):
    started = clock.now
    clock.forward(minutes=5, seconds=31)
    trip.check_in(trip.andrew_auth)
    assert check() == reminders(trip, trip.sam)
    clock.forward(seconds=9)
    # The new deadline is 5:35, after the last worker scan, but the ongoing miss began at 5:30.
    trip.check_in(trip.sam_auth, observedAt=started + 5_000, sentAt=clock.now)
    assert trip.member(trip.sam)["issues"] == ["missed_check_in"]

    assert restart(minutes=30, seconds=20) == 1  # Only Andrew's deadline gets restart grace.
    assert trip.member(trip.sam)["issues"] == ["missed_check_in"]
    client.post("/api/me/push-token", headers=trip.andrew_auth, json={"token": "ExponentPushToken[leader]"})
    post = Mock(side_effect=lambda url, json, timeout: Mock(
        status_code=200, json=lambda: {"data": [{"status": "ok"} for _ in json]}
    ))
    monkeypatch.setattr("app.push.requests.post", post)
    assert check() == [(trip.id, trip.sam, "group"), (trip.id, trip.sam, "leader_escalation")]
    assert post.call_args.kwargs["json"][-1]["data"]["type"] == "leader_escalation"


def test_a_report_from_telstra_is_not_delayed(client, running, check, restart):
    restart(minutes=20)
    client.post(f"{WEBHOOK}?group={running.id}", json={"phone": running.sam})
    assert check() == reminders(running, running.sam)


def test_restarting_again_does_not_excuse_the_same_silence_twice(running, clock, check, restart):
    restart(minutes=20)
    for _ in range(5):
        assert restart(seconds=60) == 0
    # The grace ended three minutes ago, so both alerts for both members are due.
    assert sorted((phone, kind) for _, phone, kind in check()) == [
        (running.andrew, "group"), (running.andrew, "reminder"),
        (running.sam, "group"), (running.sam, "reminder")]


def test_after_an_on_time_check_in_a_later_outage_is_excused_again(running, clock, check, restart):
    restart(minutes=20)
    running.check_in(running.andrew_auth)
    running.check_in(running.sam_auth)
    check()
    assert restart(minutes=20) == 2
    assert check() == []


def test_a_short_restart_changes_nothing_for_those_not_due(running, restart):
    assert restart(seconds=30) == 0


def test_starting_the_timer_excuses_downtime_first(app, running, clock, monkeypatch):
    thread = Mock()
    monkeypatch.setattr(alerts.threading, "Thread", thread)
    clock.forward(minutes=20)
    alerts.start_timer(app)
    thread.return_value.start.assert_called_once()
    assert running.member(running.sam)["status"] == "ok"
