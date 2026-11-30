"""Each member's status and issues. This file is the whole rule book.

While a trip is in progress, each member is "ok" or has a "warning".
A warning comes with a list of issues. Each issue has one rule, below.
Before the start and after the end nobody is checked, so the status is None.

`group` is a row of trip_groups and `member` is a row of trip_members.
"""
MINUTE = 60_000
GRACE = 30_000        # A check-in may be this late before it counts as missed.
LOW_BATTERY = 15      # Percent.

# Signal tier from the phone's LTE or 5G radio reading, as a score from 0 to 100.
#
#   power   = how far RSRP (dBm) sits between RSRP_FLOOR (0) and RSRP_CEILING (1)
#   quality = how far RSRQ (dB) sits between RSRQ_FLOOR (0) and RSRQ_CEILING (1)
#   score   = 100 * (RSRP_WEIGHT * power + (1 - RSRP_WEIGHT) * quality)
#
# RSRP is how strong the tower is, so it carries most of the weight. RSRQ is how clean it is
# (interference and load), so a strong but crowded signal drops a tier. With a typical RSRQ
# (TYPICAL_RSRQ) the tiers start near -97, -107 and -120 dBm: close to where Android's own signal
# bars change, and inside the usual vendor bands. A phone that gives no RSRQ is scored as typical.
RSRP_FLOOR, RSRP_CEILING = -130, -80    # dBm
RSRQ_FLOOR, RSRQ_CEILING = -20, -10     # dB
RSRP_WEIGHT = 0.75
TYPICAL_RSRQ = -12
# Lowest score for each tier, best first. Below the last it is "none" (shown as "No Signal").
TIER_MINIMUMS = (("good", 70), ("fair", 55), ("weak", 35))
UNAVAILABLE = "unavailable"   # No tier could be worked out.
# Service states in which the phone has no normal service, whatever the last RSRP was.
NO_SERVICE_STATES = ("out_of_service", "power_off", "emergency_only")

LOST_CONNECTION = "lost_connection"
MISSED_CHECK_IN = "missed_check_in"
LOW_BATTERY_ISSUE = "low_battery"
WEAK_SIGNAL = "weak_signal"


def trip_state(group):
    if group["started_at"] is None:
        return "not_started"
    if group["ended_at"] is not None:
        return "ended"
    return "in_progress"


def radio_score(rsrp, rsrq=None):
    """0 to 100 from the radio's RSRP (dBm) and, when the phone gives it, RSRQ (dB)."""
    def position(value, floor, ceiling):
        return min(1, max(0, (value - floor) / (ceiling - floor)))
    power = position(rsrp, RSRP_FLOOR, RSRP_CEILING)
    quality = position(TYPICAL_RSRQ if rsrq is None else rsrq, RSRQ_FLOOR, RSRQ_CEILING)
    return 100 * (RSRP_WEIGHT * power + (1 - RSRP_WEIGHT) * quality)


def signal_tier(telephony, reported, wifi=None):
    """The member's signal as (tier, source). Tier is good, fair, weak, none or unavailable.

    An active Wi-Fi connection takes priority. Missing Wi-Fi strength leaves the tier unknown.
    `telephony` is the phone's own radio reading (or None). It decides when it gives a usable
    answer: no normal service is "none", and an in-service reading is scored from RSRP and RSRQ.
    Otherwise (no reading, a permission problem, no RSRP) the tier the phone worked out from its
    network connection, `reported`, is used. With nothing usable the tier is "unavailable".
    The source identifies the reported connection, or is None when no source is known.
    """
    if isinstance(wifi, dict):
        strength = wifi.get("strength")
        if type(strength) not in (int, float) or not 0 <= strength <= 100:
            return UNAVAILABLE, "wifi"
        tier = "weak" if strength < 30 else "fair" if strength < 65 else "good"
        return tier, "wifi"

    state = (telephony or {}).get("serviceState")
    rsrp = (telephony or {}).get("rsrp")
    if state in NO_SERVICE_STATES:
        return "none", "telephony"
    if state == "in_service" and rsrp is not None:
        score = radio_score(rsrp, telephony.get("rsrq"))
        return next((tier for tier, minimum in TIER_MINIMUMS if score >= minimum), "none"), "telephony"
    if reported and reported != UNAVAILABLE:
        return reported, "phone"
    return UNAVAILABLE, None


def check_in_due(group, member):
    """The end of the member's own time to check in: the interval and the grace after the last one."""
    return member["last_check_in_at"] + group["check_in_minutes"] * MINUTE + GRACE


def check_in_deadline(group, member):
    """When the member's next check-in becomes late.

    Later than check_in_due if that time fell while the server was down or just starting
    (excused_until, set by alerts.excuse_downtime).
    """
    return max(check_in_due(group, member), member["excused_until"] or 0)


def lost_connection(member):
    """Telstra reported the phone off the network, and it has not checked in since."""
    return (member["lost_connection_at"] is not None
            and member["lost_connection_at"] >= member["last_check_in_at"])


def find_issues(group, member, now):
    """The member's issues right now, most serious first."""
    issues = []
    if lost_connection(member):
        issues.append(LOST_CONNECTION)
    if now > check_in_deadline(group, member):
        issues.append(MISSED_CHECK_IN)
    if member["battery"] is not None and member["battery"] <= LOW_BATTERY:
        issues.append(LOW_BATTERY_ISSUE)
    if member["signal"] in ("weak", "none"):
        issues.append(WEAK_SIGNAL)
    return issues


def status_and_issues(group, member, now):
    if trip_state(group) != "in_progress":
        return None, []
    issues = find_issues(group, member, now)
    return ("warning" if issues else "ok"), issues


def unreachable_since(group, member, now):
    """When the member became unreachable, or None if they can be reached."""
    times = []
    if lost_connection(member):
        times.append(member["lost_connection_at"])
    if now > check_in_deadline(group, member):
        times.append(check_in_deadline(group, member))
    return min(times) if times else None
