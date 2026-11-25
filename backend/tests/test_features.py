"""Profile, ending and leaving trips, check-in details, JSON errors and push notifications."""
from unittest.mock import Mock

import pytest

from app import create_app, push
from app.config import TestConfig
from app.trip_store import MINUTE


@pytest.fixture
def setup(tmp_path):
    now = [1_800_000_000_000]

    class Config(TestConfig):
        TRIP_DB = tmp_path / "features.sqlite3"
        TRIP_CLOCK = staticmethod(lambda: now[0])

    app = create_app(Config)
    return app, app.test_client(), now


def register(client, phone, name, **extra):
    response = client.post("/api/auth/register", json={"phone": phone, "password": "secret123", "name": name, **extra})
    assert response.status_code == 201, response.json
    return response.json["phone"], {"Authorization": f"Bearer {response.json['token']}"}


def started_trip(client):
    """Andrew leads a started trip with Sam in it."""
    andrew, andrew_auth = register(client, "0400 000 001", "Andrew Swasti")
    sam, sam_auth = register(client, "0400 000 002", "Sam Lee")
    group = client.post("/api/groups", json={"groupName": "Trail"}, headers=andrew_auth).json
    client.post("/api/groups/join", json={"joinCode": group["joinCode"]}, headers=sam_auth)
    client.post(f"/api/groups/{group['id']}/start", headers=andrew_auth)
    return group["id"], (andrew, andrew_auth), (sam, sam_auth)


def members(client, group_id, headers):
    return {m["id"]: m for m in client.get(f"/api/groups/{group_id}", headers=headers).json["members"]}


def test_register_needs_a_name_and_returns_the_profile(setup):
    _, client, _ = setup
    body = {"phone": "0400 000 001", "password": "secret123"}
    assert client.post("/api/auth/register", json=body).status_code == 400
    assert client.post("/api/auth/register", json={**body, "name": "A", "emergencyContactPhone": "0400000001"}
                       ).status_code == 400  # Your own number is not an emergency contact.
    created = client.post("/api/auth/register", json={
        **body, "name": " Andrew ", "emergencyContactName": "Mum", "emergencyContactPhone": "0412 345 678"}).json
    assert created["name"] == "Andrew"
    assert created["emergencyContactName"] == "Mum" and created["emergencyContactPhone"] == "+61412345678"
    login = client.post("/api/auth/login", json=body).json
    assert login["name"] == "Andrew" and login["token"] != created["token"]


def test_profile_can_be_read_and_changed_and_renames_in_groups(setup):
    _, client, _ = setup
    group_id, (andrew, andrew_auth), (sam, sam_auth) = started_trip(client)
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/me", headers=sam_auth).json == {
        "phone": sam, "name": "Sam Lee", "emergencyContactName": None, "emergencyContactPhone": None}
    assert members(client, group_id, andrew_auth)[sam]["initials"] == "SL"

    changed = client.patch("/api/me", headers=sam_auth, json={
        "name": "🥾 Samuel Lee", "emergencyContactName": "Dad", "emergencyContactPhone": "0412 345 678"})
    assert changed.json["emergencyContactPhone"] == "+61412345678"
    renamed = members(client, group_id, andrew_auth)[sam]
    assert renamed["name"] == "🥾 Samuel Lee" and renamed["initials"] == "SL"

    assert client.patch("/api/me", headers=sam_auth, json={"emergencyContactPhone": None}).json["emergencyContactPhone"] is None
    assert client.get("/api/me", headers=sam_auth).json["emergencyContactName"] == "Dad"
    for bad in ({}, {"name": ""}, {"emergencyContactPhone": "123"}, {"emergencyContactPhone": sam}):
        assert client.patch("/api/me", headers=sam_auth, json=bad).status_code == 400


def test_ending_a_trip_stops_monitoring(setup):
    _, client, now = setup
    group_id, (_, andrew_auth), (sam, sam_auth) = started_trip(client)
    beat = {"id": "one", "observedAt": now[0], "signal": "good"}
    assert client.post(f"/api/groups/{group_id}/end", headers=sam_auth).status_code == 403
    ended = client.post(f"/api/groups/{group_id}/end", headers=andrew_auth)
    assert ended.status_code == 200 and ended.json["endedAt"] == now[0]
    assert client.post(f"/api/groups/{group_id}/end", headers=andrew_auth).json == ended.json

    now[0] += 60 * MINUTE  # A long silence after the end raises no alerts.
    view = client.get(f"/api/groups/{group_id}", headers=andrew_auth).json
    assert view["endedAt"] == ended.json["endedAt"]
    assert all(m["badgeLabel"] == "Trip ended" and not m["alerts"] for m in view["members"])
    assert client.post(f"/api/groups/{group_id}/check-in", headers=sam_auth, json=beat).status_code == 409
    assert client.post(f"/api/groups/{group_id}/start", headers=andrew_auth).status_code == 409
    assert client.get("/api/groups", headers=sam_auth).json["groups"][0]["endedAt"] == ended.json["endedAt"]


def test_a_trip_cannot_end_before_it_starts(setup):
    _, client, _ = setup
    _, auth = register(client, "0400 000 001", "Andrew")
    group = client.post("/api/groups", json={"groupName": "Trail"}, headers=auth).json
    assert client.post(f"/api/groups/{group['id']}/end", headers=auth).status_code == 409


def test_leaving_and_removing_members(setup):
    _, client, now = setup
    group_id, (andrew, andrew_auth), (sam, sam_auth) = started_trip(client)
    _, stranger_auth = register(client, "0400 000 003", "Stranger")
    client.post(f"/api/groups/{group_id}/check-in", headers=sam_auth, json={"id": "one", "observedAt": now[0], "signal": "good"})

    assert client.post(f"/api/groups/{group_id}/leave", headers=andrew_auth).status_code == 409  # Leader stays.
    assert client.post(f"/api/groups/{group_id}/leave", headers=stranger_auth).status_code == 403
    assert client.post(f"/api/groups/{group_id}/leave", headers=sam_auth).json == {"id": group_id, "left": True}
    assert client.get("/api/groups", headers=sam_auth).json["groups"] == []
    assert client.get(f"/api/groups/{group_id}", headers=sam_auth).status_code == 403
    assert list(members(client, group_id, andrew_auth)) == [andrew]

    code = client.get(f"/api/groups/{group_id}", headers=andrew_auth).json["joinCode"]
    client.post("/api/groups/join", json={"joinCode": code}, headers=sam_auth)
    path = f"/api/groups/{group_id}/members"
    assert client.delete(f"{path}/{andrew}", headers=sam_auth).status_code == 403
    assert client.delete(f"{path}/{andrew}", headers=andrew_auth).status_code == 409
    assert client.delete(f"{path}/0499999999", headers=andrew_auth).status_code == 404
    assert client.delete(f"{path}/0400000002", headers=andrew_auth).json == {"id": group_id, "removed": sam}
    assert list(members(client, group_id, andrew_auth)) == [andrew]


def test_check_in_keeps_last_location_and_rejects_pre_trip_times(setup):
    _, client, now = setup
    group_id, (_, andrew_auth), (sam, sam_auth) = started_trip(client)
    started = now[0]
    now[0] += MINUTE
    here = {"latitude": -33.7, "longitude": 150.3}
    client.post(f"/api/groups/{group_id}/check-in", headers=sam_auth, json={"id": "gps", "observedAt": now[0], "signal": "good", "location": here})
    now[0] += MINUTE
    client.post(f"/api/groups/{group_id}/check-in", headers=sam_auth, json={"id": "no-gps", "observedAt": now[0], "signal": "weak"})
    seen = members(client, group_id, andrew_auth)[sam]
    assert seen["telemetry"]["signal"] == "weak" and seen["badgeLabel"] == "Weak"
    assert seen["telemetry"]["location"] == {**here, "observedAt": now[0] - MINUTE}

    early = client.post(f"/api/groups/{group_id}/check-in", headers=sam_auth, json={"id": "old", "observedAt": started - 1, "signal": "good"})
    assert early.status_code == 400 and "before the trip started" in early.json["error"]


def test_check_in_stores_telephony_and_battery_context(setup):
    _, client, now = setup
    group_id, (_, andrew_auth), (sam, sam_auth) = started_trip(client)
    url = f"/api/groups/{group_id}/check-in"
    now[0] += MINUTE
    reading = {"serviceState": "in_service", "rsrp": -95, "rsrq": -10, "technology": "LTE",
               "apiLevel": 34, "serviceStateAt": now[0], "signalAt": now[0], "extra": "dropped"}
    ok = client.post(url, headers=sam_auth, json={
        "id": "t1", "observedAt": now[0], "signal": "good", "battery": 7,
        "charging": False, "lowPowerMode": True, "telephony": reading})
    assert ok.status_code == 200
    seen = members(client, group_id, andrew_auth)[sam]["telemetry"]
    assert seen["telephony"] == {k: v for k, v in reading.items() if k != "extra"}
    assert (seen["battery"], seen["charging"], seen["lowPowerMode"]) == (7, False, True)

    # Older apps omit the new fields, and a bad reading is dropped without failing the check-in.
    for index, bad in enumerate((None, "x", {"serviceState": "bogus"}, {"serviceState": "in_service", "rsrp": 5},
                                 {"serviceState": "in_service", "technology": "3G"})):
        now[0] += MINUTE
        body = {"id": f"b{index}", "observedAt": now[0], "signal": "weak", "charging": "yes"}
        if bad is not None:
            body["telephony"] = bad
        assert client.post(url, headers=sam_auth, json=body).status_code == 200
        seen = members(client, group_id, andrew_auth)[sam]["telemetry"]
        assert seen["telephony"] is None and seen["charging"] is None and seen["lowPowerMode"] is None


def test_errors_are_always_json(setup):
    _, client, _ = setup
    missing = client.get("/api/nope")
    assert missing.status_code == 404 and missing.json == {"error": "No such API route."}
    wrong_method = client.put("/api/groups")
    assert wrong_method.status_code == 405 and "error" in wrong_method.json
    assert client.post("/api/auth/logout", headers={"Authorization": "Bearer made-up"}).status_code == 401


def test_push_tokens_and_alert_pushes(setup, monkeypatch):
    app, client, now = setup
    group_id, (andrew, andrew_auth), (sam, sam_auth) = started_trip(client)
    andrew_device, sam_device = "ExponentPushToken[andrew-1]", "ExponentPushToken[sam-1]"
    assert client.post("/api/me/push-token", json={"token": sam_device}).status_code == 401
    assert client.post("/api/me/push-token", headers=sam_auth, json={"token": "nonsense"}).status_code == 400
    assert client.post("/api/me/push-token", headers=andrew_auth, json={"token": andrew_device}).json == {"registered": True}
    assert client.post("/api/me/push-token", headers=sam_auth, json={"token": sam_device}).status_code == 200

    sent = []

    def expo(url, json, timeout):
        sent.extend(json)
        return Mock(json=lambda: {"data": [{"status": "ok"} for _ in json]})

    monkeypatch.setattr("app.push.requests.post", expo)
    store = app.extensions["trip_store"]

    push.dispatch(store, group_id)
    assert sent == []  # Nobody is in trouble yet.

    now[0] += 6 * MINUTE  # Sam misses a check-in; Andrew keeps checking in.
    client.post(f"/api/groups/{group_id}/check-in", headers=andrew_auth, json={"id": "a1", "observedAt": now[0], "signal": "good"})
    push.dispatch(store, group_id)
    assert [(m["to"], m["title"]) for m in sent] == [(sam_device, "Please check in")]
    assert sent[0]["data"]["groupId"] == group_id and sent[0]["data"]["phone"] == sam

    now[0] += 2 * MINUTE  # The group stage: everyone except Sam is told.
    client.post(f"/api/groups/{group_id}/check-in", headers=andrew_auth, json={"id": "a2", "observedAt": now[0], "signal": "good"})
    push.dispatch(store, group_id)
    push.dispatch(store, group_id)  # A second sweep sends nothing new.
    assert [(m["to"], m["title"]) for m in sent[1:]] == [(andrew_device, "Sam Lee may need help")]

    # Logging out forgets the device, so later stages are not pushed to it.
    client.post("/api/auth/logout", headers=andrew_auth)
    now[0] += 8 * MINUTE
    with store.transaction(group_id) as q:
        from app.monitoring import evaluate
        evaluate(q, now[0])
    push.dispatch(store, group_id)
    assert len(sent) == 2


def test_push_forgets_devices_expo_no_longer_knows(setup, monkeypatch):
    app, client, now = setup
    group_id, (_, andrew_auth), (_, sam_auth) = started_trip(client)
    client.post("/api/me/push-token", headers=sam_auth, json={"token": "ExponentPushToken[gone]"})
    monkeypatch.setattr("app.push.requests.post", lambda url, json, timeout: Mock(
        json=lambda: {"data": [{"status": "error", "details": {"error": "DeviceNotRegistered"}}]}))
    now[0] += 6 * MINUTE
    client.get(f"/api/groups/{group_id}", headers=andrew_auth)
    store = app.extensions["trip_store"]
    push.dispatch(store, group_id)
    with store.transaction() as q:
        assert q("SELECT count(*) AS n FROM hike_push_tokens").fetchone()["n"] == 0


def test_telstra_webhook_names_the_trip_in_its_url(setup):
    _, client, _ = setup
    group_id, (_, andrew_auth), (sam, _) = started_trip(client)
    webhook = "/api/webhooks/telstra_loss_of_connectivity"
    assert client.post(webhook, json={"phone": sam}).status_code == 400  # No trip named, and no default trip.
    assert client.post(f"{webhook}?group={'f' * 32}", json={"phone": sam}).status_code == 404
    # No login needed: Telstra calls this. The phone can be in the URL or the body.
    assert client.post(f"{webhook}?group={group_id}&phone=0400000002", json={}).status_code == 200
    assert members(client, group_id, andrew_auth)[sam]["incidentId"]
