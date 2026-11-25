"""The status rules on their own, with plain dictionaries. No server needed."""
from app.status import find_issues, status_and_issues, trip_state, unreachable_since

MINUTE = 60_000
START = 1_000_000_000


def group(**changes):
    return {"started_at": START, "ended_at": None, "check_in_minutes": 5, **changes}


def member(**changes):
    return {"last_check_in_at": START, "battery": 80, "signal": "good", "lost_connection_at": None, **changes}


def test_trip_state():
    assert trip_state(group(started_at=None)) == "not_started"
    assert trip_state(group()) == "in_progress"
    assert trip_state(group(ended_at=START + 1)) == "ended"


def test_a_member_who_checks_in_on_time_is_ok():
    assert status_and_issues(group(), member(), START + 4 * MINUTE) == ("ok", [])


def test_missed_check_in_starts_30_seconds_after_the_interval():
    deadline = START + 5 * MINUTE + 30_000
    assert find_issues(group(), member(), deadline) == []
    assert find_issues(group(), member(), deadline + 1) == ["missed_check_in"]
    assert find_issues(group(check_in_minutes=10), member(), deadline + 1) == []


def test_lost_connection_lasts_until_the_next_check_in():
    lost = member(lost_connection_at=START + MINUTE)
    assert find_issues(group(), lost, START + 2 * MINUTE) == ["lost_connection"]
    checked_in_since = member(lost_connection_at=START + MINUTE, last_check_in_at=START + 2 * MINUTE)
    assert find_issues(group(), checked_in_since, START + 3 * MINUTE) == []


def test_low_battery_and_weak_signal():
    assert find_issues(group(), member(battery=15), START) == ["low_battery"]
    assert find_issues(group(), member(battery=16), START) == []
    assert find_issues(group(), member(battery=None), START) == []
    assert find_issues(group(), member(signal="weak"), START) == ["weak_signal"]
    assert find_issues(group(), member(signal="none"), START) == ["weak_signal"]
    assert find_issues(group(), member(signal="fair"), START) == []


def test_several_issues_are_listed_most_serious_first():
    sam = member(lost_connection_at=START + MINUTE, battery=5, signal="weak")
    assert status_and_issues(group(), sam, START + 10 * MINUTE) == (
        "warning", ["lost_connection", "missed_check_in", "low_battery", "weak_signal"])


def test_nobody_has_issues_unless_the_trip_is_in_progress():
    sam = member(battery=5, lost_connection_at=START + 1)
    assert status_and_issues(group(started_at=None), sam, START + 60 * MINUTE) == (None, [])
    assert status_and_issues(group(ended_at=START + 2), sam, START + 60 * MINUTE) == (None, [])


def test_unreachable_since():
    deadline = START + 5 * MINUTE + 30_000
    assert unreachable_since(group(), member(battery=5, signal="weak"), START) is None
    assert unreachable_since(group(), member(), deadline + MINUTE) == deadline
    lost = member(lost_connection_at=START + MINUTE)
    assert unreachable_since(group(), lost, START + 2 * MINUTE) == START + MINUTE
    assert unreachable_since(group(), lost, deadline + MINUTE) == START + MINUTE  # The earlier of the two.


# Signal tiers

def reading(state="in_service", rsrp=None, **more):
    return {"serviceState": state, "rsrp": rsrp, **more}


def test_in_service_rsrp_is_placed_in_a_tier():
    from app.status import signal_tier
    for rsrp, tier in [(-60, "good"), (-90, "good"), (-91, "fair"), (-105, "fair"), (-106, "weak"),
                       (-120, "weak"), (-121, "none"), (-140, "none")]:
        assert signal_tier(reading(rsrp=rsrp), "good") == (tier, "telephony"), rsrp


def test_no_normal_service_is_none_whatever_the_last_rsrp_was():
    from app.status import signal_tier
    for state in ("out_of_service", "power_off", "emergency_only"):
        assert signal_tier(reading(state, rsrp=-70), "good") == ("none", "telephony")


def test_an_unusable_reading_falls_back_to_the_phones_own_signal():
    from app.status import signal_tier
    assert signal_tier(None, "fair") == ("fair", "phone")
    assert signal_tier(reading(rsrp=None), "weak") == ("weak", "phone")        # in service, no RSRP
    for state in ("unknown", "unavailable", "permission_denied"):
        assert signal_tier(reading(state, rsrp=-70), "good") == ("good", "phone")
    assert signal_tier(None, None) == (None, None)
    assert signal_tier(reading("unavailable"), None) == (None, None)
