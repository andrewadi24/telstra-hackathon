"""The status rules on their own, with plain dictionaries. No server needed."""
from app.status import find_issues, status_and_issues, trip_state, unreachable_since

MINUTE = 60_000
START = 1_000_000_000


def group(**changes):
    return {"started_at": START, "ended_at": None, "check_in_minutes": 5, **changes}


def member(**changes):
    return {"last_check_in_at": START, "battery": 80, "signal": "good", "lost_connection_at": None,
            "excused_until": None, **changes}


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


def test_an_excuse_moves_the_deadline_later_and_never_earlier():
    excused = member(excused_until=START + 20 * MINUTE)
    assert find_issues(group(), excused, START + 20 * MINUTE) == []
    assert find_issues(group(), excused, START + 20 * MINUTE + 1) == ["missed_check_in"]
    on_time_anyway = member(excused_until=START + MINUTE)
    assert find_issues(group(), on_time_anyway, START + 5 * MINUTE) == []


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

from app.status import radio_score, signal_tier  # noqa: E402

RANK = {"none": 0, "weak": 1, "fair": 2, "good": 3}


def reading(state="in_service", rsrp=None, rsrq=None, **more):
    return {"serviceState": state, "rsrp": rsrp, "rsrq": rsrq, **more}


def tier(rsrp, rsrq):
    return signal_tier(reading(rsrp=rsrp, rsrq=rsrq), "good")[0]


def test_realistic_readings_land_in_the_expected_tier():
    for rsrp, rsrq, expected in [
        (-70, -8, "good"),      # next to the tower
        (-85, -9, "good"),
        (-90, -10, "good"),
        (-100, -12, "fair"),    # typical suburban indoors
        (-105, -12, "fair"),
        (-110, -12, "weak"),    # cell edge
        (-118, -12, "weak"),
        (-125, -12, "none"),    # about to drop
        (-140, -20, "none"),
        (-90, -19, "fair"),     # strong tower, but crowded: loses a tier
        (-115, -8, "weak"),     # weak tower, but clean
        (-115, -19, "none"),    # weak tower and crowded
    ]:
        assert tier(rsrp, rsrq) == expected, (rsrp, rsrq)


def test_tiers_with_a_typical_rsrq_start_near_the_phones_own_signal_bars():
    # Typical RSRQ is -12 dB. The tiers then begin at about -97, -107 and -120 dBm.
    assert tier(-96, -12) == "good" and tier(-98, -12) == "fair"
    assert tier(-106, -12) == "fair" and tier(-108, -12) == "weak"
    assert tier(-119, -12) == "weak" and tier(-121, -12) == "none"


def test_a_phone_that_gives_no_rsrq_is_scored_as_typical():
    for rsrp in range(-140, -60):
        assert signal_tier(reading(rsrp=rsrp), None)[0] == tier(rsrp, -12), rsrp
    assert radio_score(-100) == radio_score(-100, -12)


def test_a_better_reading_is_never_a_worse_tier():
    for rsrq in (-20, -17, -14, -12, -10, -6):
        ranks = [RANK[tier(rsrp, rsrq)] for rsrp in range(-140, -60)]
        assert ranks == sorted(ranks), rsrq
    for rsrp in (-130, -115, -105, -95, -85):
        ranks = [RANK[tier(rsrp, rsrq / 2)] for rsrq in range(-40, -6)]
        assert ranks == sorted(ranks), rsrp


def test_the_score_stays_between_0_and_100_whatever_the_phone_reports():
    assert radio_score(-200, -50) == 0
    assert radio_score(0, 30) == 100


def test_no_normal_service_is_none_whatever_the_last_rsrp_was():
    for state in ("out_of_service", "power_off", "emergency_only"):
        assert signal_tier(reading(state, rsrp=-70, rsrq=-8), "good") == ("none", "telephony")


def test_an_unusable_reading_falls_back_to_the_phones_own_signal():
    assert signal_tier(None, "fair") == ("fair", "phone")
    assert signal_tier(reading(rsrp=None), "weak") == ("weak", "phone")        # in service, no RSRP
    for state in ("unavailable", "permission_denied"):
        assert signal_tier(reading(state, rsrp=-70), "good") == ("good", "phone")


def test_with_nothing_usable_the_tier_is_unavailable():
    assert signal_tier(None, None) == ("unavailable", None)
    assert signal_tier(reading("unavailable"), None) == ("unavailable", None)
    assert signal_tier(reading(rsrp=None), "unavailable") == ("unavailable", None)
