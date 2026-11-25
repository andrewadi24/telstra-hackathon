"""Each member's status and issues. This file is the whole rule book.

While a trip is in progress, each member is "ok" or has a "warning".
A warning comes with a list of issues. Each issue has one rule, below.
Before the start and after the end nobody is checked, so the status is None.

`group` is a row of trip_groups and `member` is a row of trip_members.
"""
MINUTE = 60_000
GRACE = 30_000        # A check-in may be this late before it counts as missed.
LOW_BATTERY = 15      # Percent.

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


def check_in_deadline(group, member):
    """When the member's next check-in becomes late."""
    return member["last_check_in_at"] + group["check_in_minutes"] * MINUTE + GRACE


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
