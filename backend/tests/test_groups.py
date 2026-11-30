"""Groups: create, join, the trip screen, check-ins, and who may do what."""
MINUTE = 60_000
WEBHOOK = "/api/webhooks/telstra_loss_of_connectivity"


def test_every_group_route_needs_a_login(client):
    routes = [
        ("get", "/api/groups"),
        ("post", "/api/groups"),
        ("post", "/api/groups/join"),
        ("get", "/api/groups/abc"),
        ("post", "/api/groups/abc/check-in"),
        ("post", "/api/groups/abc/start"),
        ("delete", "/api/groups/abc"),
    ]
    for method, path in routes:
        assert getattr(client, method)(path).status_code == 401, path
    assert client.get("/api/groups", headers={"Authorization": "Bearer wrong"}).status_code == 401


# Creating and joining

def test_create_group(client, register):
    andrew, auth = register("0400 000 001", "Andrew Swasti")
    created = client.post("/api/groups", json={"name": "Blue Mountains"}, headers=auth)
    assert created.status_code == 201
    assert created.json == {
        "id": created.json["id"],
        "name": "Blue Mountains",
        "joinCode": created.json["joinCode"],
        "leaderPhone": andrew,
        "state": "not_started",
        "checkInMinutes": 5,
        "startedAt": None,
    }
    assert len(created.json["joinCode"]) == 6


def test_a_group_needs_a_name(client, register):
    _, auth = register("0400 000 001", "Andrew Swasti")
    assert client.post("/api/groups", json={"name": " "}, headers=auth).status_code == 400


def test_join_with_the_code(client, group, register):
    _, priya_auth = register("0400 000 003", "Priya Nair")
    assert client.get(group.url, headers=priya_auth).status_code == 403  # Not a member yet.

    code = {"joinCode": group.join_code.lower()}  # Upper or lower case both work.
    joined = client.post("/api/groups/join", json=code, headers=priya_auth)
    again = client.post("/api/groups/join", json=code, headers=priya_auth)
    assert joined.json["id"] == group.id
    assert again.json == joined.json  # Joining twice is harmless.
    assert client.get("/api/groups", headers=priya_auth).json == {"groups": [joined.json]}


def test_join_with_a_wrong_code(client, group, register):
    _, priya_auth = register("0400 000 003", "Priya Nair")
    wrong = client.post("/api/groups/join", json={"joinCode": "ZZZZZZ"}, headers=priya_auth)
    assert wrong.status_code == 404


def test_joining_a_trip_in_progress_counts_as_a_check_in(client, trip, register, clock):
    clock.forward(minutes=20)
    priya, priya_auth = register("0400 000 003", "Priya Nair")
    client.post("/api/groups/join", json={"joinCode": trip.join_code}, headers=priya_auth)
    assert trip.member(priya)["status"] == "ok"
    assert trip.member(priya)["lastCheckInAt"] == clock.now


NO_TELEMETRY = {"telephony": None, "charging": None, "lowPowerMode": None, "signalSource": None}

# The trip screen

def test_nobody_has_a_status_before_the_start(group):
    members = group.screen()["members"]
    assert [m["name"] for m in members] == ["Andrew Swasti", "Sam Lee"]
    assert [m["status"] for m in members] == [None, None]
    assert [m["issues"] for m in members] == [[], []]


def test_trip_screen_shape(trip, clock):
    clock.forward(minutes=1)
    trip.check_in(trip.sam_auth, battery=80, signal="good",
                  location={"latitude": -33.7125, "longitude": 150.3119})
    assert trip.screen() == {
        "id": trip.id,
        "name": "Blue Mountains",
        "joinCode": trip.join_code,
        "leaderPhone": trip.andrew,
        "state": "in_progress",
        "checkInMinutes": 5,
        "startedAt": clock.now - MINUTE,
        "members": [
            {
                "phone": trip.andrew,
                "name": "Andrew Swasti",
                "status": "ok",
                "issues": [],
                "lastCheckInAt": clock.now - MINUTE,
                "battery": None,
                "signal": "unavailable",
                "location": None,
                "telemetry": NO_TELEMETRY,
            },
            {
                "phone": trip.sam,
                "name": "Sam Lee",
                "status": "ok",
                "issues": [],
                "lastCheckInAt": clock.now,
                "battery": 80,
                "signal": "good",
                "location": {"latitude": -33.7125, "longitude": 150.3119, "at": clock.now, "accuracy": None},
                "telemetry": {**NO_TELEMETRY, "signalSource": "phone"},
            },
        ],
    }


def test_starting_again_keeps_the_first_start_time(group, clock):
    started = clock.now
    first = group.client.post(f"{group.url}/start", headers=group.andrew_auth)
    clock.forward(minutes=10)
    again = group.client.post(f"{group.url}/start", headers=group.andrew_auth)
    assert first.json["startedAt"] == again.json["startedAt"] == group.screen()["startedAt"] == started


def test_a_new_profile_name_shows_in_the_group(client, trip):
    client.patch("/api/me", headers=trip.sam_auth, json={"name": "Samuel Lee"})
    assert trip.member(trip.sam)["name"] == "Samuel Lee"


# Checking in

def test_check_in_reply_says_when_the_next_one_is_due(trip, clock):
    assert trip.check_in(trip.sam_auth).json == {
        "checkedInAt": clock.now,
        "checkInMinutes": 5,
        "nextCheckInDueAt": clock.now + 5 * MINUTE,
    }


def test_a_check_in_without_location_keeps_the_last_known_one(trip, clock):
    here = {"latitude": -33.7, "longitude": 150.3}
    trip.check_in(trip.sam_auth, location=here, battery=50)
    recorded = clock.now
    clock.forward(minutes=3)
    trip.check_in(trip.sam_auth, battery=48)

    sam = trip.member(trip.sam)
    assert sam["lastCheckInAt"] == clock.now
    assert sam["battery"] == 48
    assert sam["location"] == {**here, "at": recorded, "accuracy": None}


def test_check_in_rejects_bad_values(trip):
    bad_bodies = [
        {"battery": 101},
        {"battery": "full"},
        {"signal": "excellent"},
        {"location": {"latitude": 95, "longitude": 0}},
        {"location": "Sydney"},
    ]
    for body in bad_bodies:
        assert trip.check_in(trip.sam_auth, **body).status_code == 400, body


def test_no_check_in_before_the_start_or_after_the_end(client, group):
    assert group.check_in(group.sam_auth).status_code == 409
    client.post(f"{group.url}/start", headers=group.andrew_auth)
    client.post(f"{group.url}/end", headers=group.andrew_auth)
    assert group.check_in(group.sam_auth).status_code == 409


# Late check-ins: queued on the phone while it had no connection

HERE = {"latitude": -33.7, "longitude": 150.3}
THERE = {"latitude": -33.8, "longitude": 150.4}


def test_a_late_check_in_is_dated_when_the_phone_took_it(trip, clock):
    clock.forward(minutes=20)
    taken = clock.now - 8 * MINUTE
    reply = trip.check_in(trip.sam_auth, observedAt=taken, sentAt=clock.now)

    assert reply.json == {"checkedInAt": taken, "checkInMinutes": 5, "nextCheckInDueAt": taken + 5 * MINUTE}
    sam = trip.member(trip.sam)
    assert (sam["lastCheckInAt"], sam["issues"]) == (taken, ["missed_check_in"])


def test_a_wrong_phone_clock_does_not_matter(trip, clock):
    clock.forward(minutes=20)
    for error in (-60 * MINUTE, 60 * MINUTE):  # The phone is an hour slow, then an hour fast.
        phone_now = clock.now + error
        trip.check_in(trip.sam_auth, observedAt=phone_now - MINUTE, sentAt=phone_now,
                      location={**HERE, "observedAt": phone_now - 2 * MINUTE})
        sam = trip.member(trip.sam)
        assert sam["lastCheckInAt"] == clock.now - MINUTE
        assert sam["location"]["at"] == clock.now - 2 * MINUTE
        clock.forward(minutes=3)


def test_without_sent_at_the_phones_time_is_used_as_it_is(trip, clock):
    clock.forward(minutes=20)
    trip.check_in(trip.sam_auth, observedAt=clock.now - MINUTE)
    assert trip.member(trip.sam)["lastCheckInAt"] == clock.now - MINUTE


def test_a_check_in_is_dated_between_the_trip_start_and_now(trip, clock):
    started = clock.now
    clock.forward(minutes=20)
    trip.check_in(trip.sam_auth, observedAt=started - 60 * MINUTE, sentAt=clock.now)
    assert trip.member(trip.sam)["lastCheckInAt"] == started
    trip.check_in(trip.sam_auth, observedAt=clock.now + 60 * MINUTE)
    assert trip.member(trip.sam)["lastCheckInAt"] == clock.now


def test_a_bad_time_or_accuracy_is_ignored_and_never_refuses_the_check_in(trip, clock):
    for bad in ("yesterday", -1, True, [], 10 ** 30):
        clock.forward(minutes=1)
        reply = trip.check_in(trip.sam_auth, observedAt=bad, sentAt=bad,
                              location={**HERE, "observedAt": bad, "accuracy": bad})
        assert reply.status_code == 200, bad
        sam = trip.member(trip.sam)
        assert sam["lastCheckInAt"] == clock.now
        assert sam["location"] == {**HERE, "at": clock.now, "accuracy": None}


def test_an_older_check_in_does_not_replace_newer_readings(trip, clock):
    clock.forward(minutes=10)
    trip.check_in(trip.sam_auth, battery=40, signal="good", location={**HERE, "accuracy": 12.5})
    newest = clock.now
    clock.forward(minutes=1)
    trip.check_in(trip.sam_auth, battery=90, signal="weak", location=THERE,
                  observedAt=newest - 5 * MINUTE, sentAt=clock.now)

    sam = trip.member(trip.sam)
    assert (sam["lastCheckInAt"], sam["battery"], sam["signal"]) == (newest, 40, "good")
    assert sam["location"] == {**HERE, "at": newest, "accuracy": 12.5}


def test_a_position_keeps_its_own_fix_time_and_an_older_one_is_not_used(trip, clock):
    clock.forward(minutes=10)
    fixed = clock.now - MINUTE
    trip.check_in(trip.sam_auth, observedAt=clock.now, sentAt=clock.now,
                  location={**HERE, "observedAt": fixed, "accuracy": 8})
    assert trip.member(trip.sam)["location"] == {**HERE, "at": fixed, "accuracy": 8}

    clock.forward(minutes=1)
    trip.check_in(trip.sam_auth, observedAt=clock.now, sentAt=clock.now,
                  location={**THERE, "observedAt": fixed - MINUTE, "accuracy": 3})
    sam = trip.member(trip.sam)
    assert sam["lastCheckInAt"] == clock.now
    assert sam["location"] == {**HERE, "at": fixed, "accuracy": 8}


def test_only_a_check_in_taken_after_the_loss_clears_lost_connection(client, trip, clock):
    clock.forward(minutes=2)
    client.post(f"{WEBHOOK}?group={trip.id}", json={"phone": trip.sam})
    lost = clock.now
    clock.forward(seconds=30)
    trip.check_in(trip.sam_auth, observedAt=lost - MINUTE, sentAt=clock.now)
    assert trip.member(trip.sam)["issues"] == ["lost_connection"]
    trip.check_in(trip.sam_auth, observedAt=lost + 10_000, sentAt=clock.now)
    assert trip.member(trip.sam)["issues"] == []


# Issues

def test_missed_check_in_then_recovery(trip, clock):
    clock.forward(minutes=5, seconds=30)  # The last moment that is still on time.
    missed_since = clock.now
    assert trip.member(trip.sam)["status"] == "ok"

    clock.forward(seconds=1)
    assert trip.member(trip.sam)["status"] == "warning"
    assert trip.member(trip.sam)["issues"] == ["missed_check_in"]

    trip.check_in(trip.sam_auth)
    sam = trip.member(trip.sam)
    assert sam["status"] == "ok"
    assert sam["issues"] == []
    assert sam["lastCheckInRecovery"] == {"missedSince": missed_since, "reconnectedAt": clock.now}


def test_queued_check_ins_keep_the_original_missed_deadline_when_contact_resumes(trip, clock):
    missed_since = clock.now + 5 * MINUTE + 30_000
    clock.forward(minutes=20)

    trip.check_in(trip.sam_auth, observedAt=clock.now - 8 * MINUTE, sentAt=clock.now)
    sam = trip.member(trip.sam)
    assert sam["issues"] == ["missed_check_in"]
    assert "lastCheckInRecovery" not in sam

    trip.check_in(trip.sam_auth, observedAt=clock.now - 2 * MINUTE, sentAt=clock.now)
    expected = {"missedSince": missed_since, "reconnectedAt": clock.now}
    sam = trip.member(trip.sam)
    assert sam["status"] == "ok"
    assert sam["lastCheckInAt"] == clock.now - 2 * MINUTE
    assert sam["lastCheckInRecovery"] == expected
    assert "lastCheckInRecovery" not in trip.member(trip.andrew)

    clock.forward(minutes=1)
    trip.check_in(trip.sam_auth)
    assert trip.member(trip.sam)["lastCheckInRecovery"] == expected

    next_miss = clock.now + 5 * MINUTE + 30_000
    clock.forward(minutes=6)
    trip.check_in(trip.sam_auth)
    assert trip.member(trip.sam)["lastCheckInRecovery"] == {"missedSince": next_miss, "reconnectedAt": clock.now}


def test_several_issues_at_once(client, trip, clock):
    trip.check_in(trip.sam_auth, battery=5, signal="weak")
    assert trip.member(trip.sam)["issues"] == ["low_battery", "weak_signal"]

    client.post(f"{WEBHOOK}?group={trip.id}&phone=0400000002")
    clock.forward(minutes=6)
    sam = trip.member(trip.sam)
    assert sam["status"] == "warning"
    assert sam["issues"] == ["lost_connection", "missed_check_in", "low_battery", "weak_signal"]


# The Telstra webhook

def test_telstra_webhook_marks_the_member_until_they_check_in(client, trip, clock):
    clock.forward(minutes=1)
    reported = client.post(f"{WEBHOOK}?group={trip.id}", json={"phone": trip.sam})  # No login needed.
    assert reported.status_code == 200
    assert trip.member(trip.sam)["issues"] == ["lost_connection"]
    assert trip.member(trip.andrew)["issues"] == []

    clock.forward(seconds=10)
    trip.check_in(trip.sam_auth)
    assert trip.member(trip.sam)["issues"] == []


def test_telstra_webhook_rejects_what_it_cannot_place(client, trip):
    no_trip = client.post(WEBHOOK, json={"phone": trip.sam})
    no_phone = client.post(f"{WEBHOOK}?group={trip.id}")
    not_a_member = client.post(f"{WEBHOOK}?group={trip.id}&phone=0499999999")
    assert no_trip.status_code == 404
    assert no_phone.status_code == 400
    assert not_a_member.status_code == 404


# What only the leader may do

def test_only_the_leader_starts_the_trip(client, group):
    start = f"{group.url}/start"
    assert client.post(start, headers=group.sam_auth).status_code == 403
    assert client.post(start, headers=group.andrew_auth).json["state"] == "in_progress"
    assert client.post(start, headers=group.andrew_auth).json["state"] == "in_progress"  # Twice is harmless.


def test_only_the_leader_ends_the_trip(client, group):
    end = f"{group.url}/end"
    assert client.post(end, headers=group.andrew_auth).status_code == 409  # Not started yet.
    client.post(f"{group.url}/start", headers=group.andrew_auth)
    assert client.post(end, headers=group.sam_auth).status_code == 403
    assert client.post(end, headers=group.andrew_auth).json["state"] == "ended"


def test_only_the_leader_sets_the_check_in_interval(client, trip, clock):
    interval = f"{trip.url}/check-in-interval"
    as_sam = client.put(interval, headers=trip.sam_auth, json={"checkInMinutes": 1})
    assert as_sam.status_code == 403
    for bad in (0, 1441, 1.5, "5", None):
        reply = client.put(interval, headers=trip.andrew_auth, json={"checkInMinutes": bad})
        assert reply.status_code == 400, bad

    changed = client.put(interval, headers=trip.andrew_auth, json={"checkInMinutes": 10})
    assert changed.json["checkInMinutes"] == 10
    clock.forward(minutes=9)  # Late under the old 5 minutes, on time under the new 10.
    assert [m["status"] for m in trip.screen()["members"]] == ["ok", "ok"]


def test_an_ended_trip_is_closed(client, trip, register, clock):
    client.post(f"{trip.url}/end", headers=trip.andrew_auth)
    clock.forward(minutes=60)  # Silence after the end is not an issue.
    screen = trip.screen()
    assert screen["state"] == "ended"
    assert [m["status"] for m in screen["members"]] == [None, None]

    _, late_auth = register("0400 000 003", "Late")
    start = client.post(f"{trip.url}/start", headers=trip.andrew_auth)
    interval = client.put(f"{trip.url}/check-in-interval", headers=trip.andrew_auth,
                          json={"checkInMinutes": 5})
    join = client.post("/api/groups/join", json={"joinCode": trip.join_code}, headers=late_auth)
    assert start.status_code == 409
    assert interval.status_code == 409
    assert join.status_code == 409


# Leaving, removing and deleting

def test_a_member_can_leave(client, trip):
    assert client.post(f"{trip.url}/leave", headers=trip.sam_auth).json == {"id": trip.id, "left": True}
    assert client.get("/api/groups", headers=trip.sam_auth).json == {"groups": []}
    assert client.get(trip.url, headers=trip.sam_auth).status_code == 403


def test_the_leader_and_strangers_cannot_leave(client, trip, register):
    _, stranger_auth = register("0400 000 003", "Stranger")
    assert client.post(f"{trip.url}/leave", headers=trip.andrew_auth).status_code == 409
    assert client.post(f"{trip.url}/leave", headers=stranger_auth).status_code == 403


def test_the_leader_can_remove_a_member(client, trip):
    members = f"{trip.url}/members"
    assert client.delete(f"{members}/{trip.andrew}", headers=trip.sam_auth).status_code == 403
    # The leader cannot remove themselves.
    assert client.delete(f"{members}/{trip.andrew}", headers=trip.andrew_auth).status_code == 409
    assert client.delete(f"{members}/0499999999", headers=trip.andrew_auth).status_code == 404

    removed = client.delete(f"{members}/0400000002", headers=trip.andrew_auth)
    assert removed.json == {"id": trip.id, "removed": trip.sam}
    assert [m["phone"] for m in trip.screen()["members"]] == [trip.andrew]


def test_only_the_leader_deletes_the_group(client, trip):
    assert client.delete(trip.url, headers=trip.sam_auth).status_code == 403
    assert client.delete(trip.url, headers=trip.andrew_auth).json == {"id": trip.id, "deleted": True}
    assert client.get(trip.url, headers=trip.andrew_auth).status_code == 404
    assert client.get("/api/groups", headers=trip.andrew_auth).json == {"groups": []}


# Telemetry on check-ins

RADIO = {"serviceState": "in_service", "rsrp": -98, "rsrq": -11, "technology": "LTE",
         "apiLevel": 34, "serviceStateAt": 1, "signalAt": 2}


def test_check_in_stores_the_telemetry_and_derives_the_signal_from_it(trip):
    # The phone's network state says "weak", but the radio (-98 dBm, -11 dB) says "good".
    trip.check_in(trip.sam_auth, signal="weak", charging=False, lowPowerMode=True,
                  telephony={**RADIO, "extra": "dropped"})
    sam = trip.member(trip.sam)
    assert sam["signal"] == "good"
    assert sam["telemetry"] == {"telephony": RADIO, "charging": False, "lowPowerMode": True,
                                "signalSource": "telephony"}
    assert sam["issues"] == []


def test_a_weak_radio_reading_raises_weak_signal_even_if_the_phone_says_good(trip):
    trip.check_in(trip.sam_auth, signal="good", telephony={**RADIO, "rsrp": -112})
    assert trip.member(trip.sam)["signal"] == "weak"
    assert trip.member(trip.sam)["issues"] == ["weak_signal"]


def test_wifi_strength_takes_priority_over_cellular_service_and_changes_with_transport(trip):
    offline_radio = {**RADIO, "serviceState": "out_of_service", "rsrp": None}
    for strength, tier, issues in (
        (0, "weak", ["weak_signal"]), (29, "weak", ["weak_signal"]),
        (30, "fair", []), (64, "fair", []), (65, "good", []), (100, "good", []),
    ):
        assert trip.check_in(trip.sam_auth, wifi={"strength": strength}, telephony=offline_radio).status_code == 200
        member = trip.member(trip.sam)
        assert (member["signal"], member["issues"]) == (tier, issues)
        assert member["telemetry"]["signalSource"] == "wifi"
        assert member["telemetry"]["telephony"] == offline_radio

    trip.check_in(trip.sam_auth, telephony=offline_radio)
    member = trip.member(trip.sam)
    assert (member["signal"], member["telemetry"]["signalSource"]) == ("none", "telephony")


def test_wifi_without_a_usable_strength_stays_unknown(trip):
    for strength in (None, True, "100", -1, 101):
        reply = trip.check_in(trip.sam_auth, wifi={"strength": strength}, telephony=RADIO)
        assert reply.status_code == 200
        member = trip.member(trip.sam)
        assert (member["signal"], member["telemetry"]["signalSource"], member["issues"]) == (
            "unavailable", "wifi", [],
        )


def test_without_a_usable_reading_the_phones_own_signal_is_used(trip):
    trip.check_in(trip.sam_auth, signal="weak", telephony={**RADIO, "serviceState": "permission_denied"})
    sam = trip.member(trip.sam)
    assert (sam["signal"], sam["telemetry"]["signalSource"]) == ("weak", "phone")


def test_each_check_in_replaces_the_previous_telemetry(trip):
    trip.check_in(trip.sam_auth, telephony=RADIO, charging=True)
    trip.check_in(trip.sam_auth, signal="good")
    sam = trip.member(trip.sam)
    assert sam["telemetry"] == {"telephony": None, "charging": None, "lowPowerMode": None,
                                "signalSource": "phone"}


def test_the_signal_is_unavailable_until_something_usable_is_reported(trip):
    assert trip.member(trip.sam)["signal"] == "unavailable"
    trip.check_in(trip.sam_auth, battery=50)
    sam = trip.member(trip.sam)
    assert (sam["signal"], sam["telemetry"]["signalSource"], sam["issues"]) == ("unavailable", None, [])
    assert trip.check_in(trip.sam_auth, signal="unavailable").status_code == 200
    assert trip.member(trip.sam)["signal"] == "unavailable"


def test_a_radio_with_no_service_is_none(trip):
    trip.check_in(trip.sam_auth, signal="good", telephony={**RADIO, "serviceState": "out_of_service", "rsrp": None})
    sam = trip.member(trip.sam)
    assert (sam["signal"], sam["issues"]) == ("none", ["weak_signal"])


def test_the_old_unknown_service_state_is_stored_as_unavailable(trip):
    trip.check_in(trip.sam_auth, signal="fair", telephony={**RADIO, "serviceState": "unknown"})
    sam = trip.member(trip.sam)
    assert sam["telemetry"]["telephony"]["serviceState"] == "unavailable"
    assert (sam["signal"], sam["telemetry"]["signalSource"]) == ("fair", "phone")


def test_malformed_telemetry_is_dropped_and_never_refuses_the_check_in(trip):
    for bad in ("LTE", [], {"serviceState": "banana"}, {**RADIO, "rsrp": 5}, {**RADIO, "rsrp": "x"},
                {**RADIO, "technology": "3G"}, {**RADIO, "signalAt": -1}, {**RADIO, "apiLevel": 1.5}):
        response = trip.check_in(trip.sam_auth, signal="good", telephony=bad, charging="yes", lowPowerMode=1)
        assert response.status_code == 200, bad
        sam = trip.member(trip.sam)
        assert sam["telemetry"]["telephony"] is None and sam["telemetry"]["charging"] is None
        assert sam["telemetry"]["lowPowerMode"] is None and sam["signal"] == "good"


def test_an_old_database_gains_the_telemetry_columns(tmp_path):
    import sqlite3
    from app.db import Database
    path = tmp_path / "old.sqlite3"
    connection = sqlite3.connect(path)
    connection.execute("CREATE TABLE trip_members (group_id TEXT, phone TEXT, signal TEXT)")
    connection.commit()
    connection.close()
    database = Database(path)
    with database.transaction() as q:
        columns = {row["name"] for row in q("PRAGMA table_info(trip_members)").fetchall()}
    assert {"signal_source", "telephony", "charging", "low_power_mode", "location_accuracy",
            "excused_until", "first_missed_at", "last_missed_since", "last_reconnected_at"} <= columns
