from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from app import create_app
from app.config import TestConfig
from app.trip_store import DEMO_GROUP_ID, LEADER_ID, MINUTE, ROSTER


@pytest.fixture
def trip(tmp_path):
    time = [1_790_000_000_000]
    class Config(TestConfig):
        TRIP_DB = tmp_path / "hike.db"
        TRIP_CLOCK = staticmethod(lambda: time[0])
    app = create_app(Config)
    return app, app.test_client(), time


def member(client, member_id):
    return next(m for m in client.get("/api/group").json["members"] if m["id"] == member_id)


def sample(client, id, observed, member_id="4", **extra):
    return client.post(f"/api/members/{member_id}/check-ins", json={
        "id": id, "observedAt": observed, "battery": 82, "signal": "fair", **extra,
    })


def test_loss_outage_location_and_deadlines(trip):
    _, client, time = trip
    assert member(client, "4")["verdict"] is None
    assert member(client, "1")["verdict"] == "suspicious"
    assert member(client, "2")["verdict"] == "outage"
    assert member(client, "5")["verdict"] == "expected"
    path = "/api/members/4/mock-signals"
    assert client.post(path, json={"currentOutage": True}).status_code == 200
    assert client.post("/api/webhooks/telstra_loss_of_connectivity",
                       json={"memberId": "4", "observedAt": time[0]}).status_code == 200
    assert member(client, "4")["verdict"] == "outage"
    result = client.post(path, json={"currentOutage": False, "verificationResult": "PARTIAL"})
    assert result.json["verdict"] == "suspicious"
    assert "partially" in result.json["reason"]
    time[0] += 9 * MINUTE
    assert member(client, "5")["verdict"] == "overdue"
    time[0] += 21 * MINUTE
    assert member(client, "4")["verdict"] == "overdue"


def test_offline_replay_restart_and_resolution(trip):
    app, client, time = trip
    old = time[0]
    time[0] += 20 * MINUTE
    loss = {"memberId": "4", "observedAt": time[0]}
    client.post("/api/webhooks/telstra_loss_of_connectivity", json=loss)
    incident = member(client, "4")["incidentId"]
    assert incident
    for _ in range(2):
        assert sample(client, "offline-1", old + MINUTE).status_code == 200
    assert member(client, "4")["incidentId"] == incident
    assert sample(client, "offline-1", old + MINUTE, battery=9).status_code == 409
    time[0] += 1000
    assert sample(client, "fresh", time[0]).status_code == 200
    client.post("/api/webhooks/telstra_loss_of_connectivity", json=loss)
    sample(client, "delayed", old + 2 * MINUTE)
    assert member(client, "4")["incidentId"] is None
    with app.extensions["trip_store"].transaction(DEMO_GROUP_ID) as q:
        count = q("SELECT count(*) AS n FROM hike_checkins").fetchone()["n"]
        assert count == 3
    class Restart(TestConfig):
        TRIP_DB = app.config["TRIP_DB"]
        TRIP_CLOCK = staticmethod(lambda: time[0])
    assert member(create_app(Restart).test_client(), "4")["lastCheckInAt"] == time[0]


def test_alert_stages_atomic_claim_and_recovery(trip):
    app, client, time = trip
    sam = member(client, "1")
    assert [e["stage"] for e in sam["alerts"]] == ["nudge"]
    path = f"/api/incidents/{sam['incidentId']}/claim"
    assert client.post(path, json={"memberId": "3"}).status_code == 409
    time[0] += 2 * MINUTE
    barrier = Barrier(2)
    def claim(actor):
        with app.test_client() as device:
            barrier.wait()
            return actor, device.post(path, json={"memberId": actor}).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = dict(pool.map(claim, ("3", "4")))
    assert sorted(results.values()) == [200, 409]
    owner = next(k for k, v in results.items() if v == 200)
    assert client.post(path, json={"memberId": owner}).status_code == 200
    time[0] += 8 * MINUTE
    for _ in range(2):
        state = member(client, "1")
        assert state["claimedBy"] == owner
        assert [e["stage"] for e in state["alerts"]] == ["nudge", "group", "family_sms", "guidance"]
    with app.extensions["trip_store"].transaction(DEMO_GROUP_ID) as q:
        assert q("SELECT count(*) AS n FROM hike_alerts WHERE incident=?",
                 (sam["incidentId"],)).fetchone()["n"] == 4
    sample(client, "recovered", time[0], member_id="1")
    assert client.post(path, json={"memberId": owner}).status_code == 409


def test_invalid_sample_does_not_change_member(trip):
    _, client, time = trip
    before = member(client, "4")["telemetry"]
    assert sample(client, "bad", time[0], battery=123).status_code == 400
    assert sample(client, "bad", time[0], location={"latitude": -95, "longitude": 0}).status_code == 400
    assert member(client, "4")["telemetry"] == before


def test_portal_scenario_requests_feed_the_same_verdict(trip, monkeypatch):
    from unittest.mock import Mock
    app, client, time = trip
    app.config.update(TELSTRA_SANDBOX_TOKEN="test", TELSTRA_AVAILABILITY_URL="https://mock/area",
                      TELSTRA_VERIFICATION_URL="https://mock/verify",
                      TELSTRA_SUBSCRIPTIONS_URL="https://mock/subscribe",
                      TELSTRA_CALLBACK_URL="https://trip.example/api/webhooks/telstra_loss_of_connectivity")
    replies = [{"current": [{"description": "Mock outage"}]},
               {"verificationResult": "TRUE", "lastLocationTime": "2026-11-01T11:20:00Z"},
               {"subscriptions": [{"status": 201}]}]
    send = Mock(side_effect=[Mock(json=Mock(return_value=r)) for r in replies])
    monkeypatch.setattr("app.telstra_sandbox.requests.request", send)
    client.post("/api/webhooks/telstra_loss_of_connectivity?memberId=4",
                json={"observedAt": time[0]})
    result = client.post("/api/members/4/sandbox-signals")
    assert result.json["verdict"] == "outage"
    assert result.json["mockSignals"]["locationVerification"] == replies[1]
    assert client.post("/api/members/4/sandbox-subscription").json == replies[2]
    query, verify, subscribe = send.call_args_list
    assert query.kwargs["params"]["postcode"] == "3381"
    assert verify.kwargs["json"]["area"]["areaType"] == "CIRCLE"
    sub = subscribe.kwargs["json"]["subscriptions"][0]
    assert sub["notificationDestination"].endswith("?memberId=4")
    assert verify.kwargs["json"]["device"]["phoneNumber"] == "+" + sub["msisdn"][0]


def test_family_sms_is_simulated_by_default_and_sent_once_when_configured(trip, monkeypatch):
    from unittest.mock import Mock
    from app.family_sms import dispatch
    app, client, time = trip
    incident = member(client, "1")["incidentId"]
    time[0] += 5 * MINUTE
    assert member(client, "1")["alerts"][-1]["delivery"] == "simulated"
    send = Mock(return_value=Mock(status_code=201))
    monkeypatch.setattr("app.family_sms.requests.post", send)
    store = app.extensions["trip_store"]
    dispatch(store, {})
    send.assert_not_called()
    config = {"TWILIO_ACCOUNT_SID": "test", "TWILIO_AUTH_TOKEN": "test",
              "TWILIO_FROM_NUMBER": "demo-sender", "TRIP_FAMILY_NUMBERS": {"1": "demo-family"}}
    dispatch(store, config)
    dispatch(store, config)
    send.assert_called_once()
    assert send.call_args.kwargs["data"]["To"] == "demo-family"
    assert ROSTER[0][1] in send.call_args.kwargs["data"]["Body"]
    history = client.get(f"/api/incidents/{incident}/alerts").json
    assert history[-1]["delivery"] == "accepted"


def test_only_andrew_can_set_the_trip_interval(trip):
    app, leader, _ = trip
    follower = app.test_client()
    group = follower.get("/api/group").json
    assert group["leaderId"] == LEADER_ID
    endpoint = "/api/group/heartbeat"
    for identity in ({}, {"memberId": "3"}, {"memberId": "unknown"}):
        response = follower.put(endpoint, json={**identity, "intervalMinutes": 1})
        assert response.status_code == 403
    assert leader.get("/api/group").json["heartbeat"] == group["heartbeat"]

    for invalid in (0, 1441, 1.5, True):
        response = leader.put(endpoint, json={"memberId": group["leaderId"], "intervalMinutes": invalid})
        assert response.status_code == 400
    for minutes in (1, 7, 1440):
        response = leader.put(endpoint, json={"memberId": group["leaderId"], "intervalMinutes": minutes})
        assert response.status_code == 200
        assert response.json["intervalMs"] == minutes * MINUTE
        assert follower.get("/api/group").json["heartbeat"] == response.json


def test_shared_schedule_grace_replay_and_reconfiguration(trip):
    app, client, time = trip
    schedule = client.get("/api/group").json["heartbeat"]
    assert schedule["intervalMs"] == 5 * MINUTE
    slot = schedule["nextAt"]
    time[0] = slot
    for person in ("3", "4"):
        assert sample(client, f"{slot}-heartbeat", slot, person, heartbeatAt=slot).status_code == 200
    assert sample(client, f"{slot}-heartbeat", slot + 2, heartbeatAt=slot, battery=12).status_code == 200
    assert member(client, "4")["telemetry"]["battery"] == 82
    time[0] += 4 * MINUTE
    assert member(client, "4")["verdict"] is None
    assert app.test_client().get("/api/group").json["heartbeat"]["nextAt"] == slot + 5 * MINUTE
    time[0] = slot + 5 * MINUTE + schedule["graceMs"] - 1
    assert member(client, "4")["missedHeartbeats"] == 0
    time[0] += 1
    assert member(client, "4")["missedHeartbeats"] == 1
    assert member(client, "4")["verdict"] == "suspicious"
    assert sample(client, f"{slot}-heartbeat", slot, "4", heartbeatAt=slot).status_code == 200
    assert member(client, "4")["missedHeartbeats"] == 1
    updated = client.put("/api/group/heartbeat", json={"memberId": "4", "intervalMinutes": 2}).json
    assert updated["nextAt"] == slot + 7 * MINUTE
    class Restart(TestConfig):
        TRIP_DB = app.config["TRIP_DB"]
        TRIP_CLOCK = staticmethod(lambda: time[0])
    other = create_app(Restart).test_client()
    assert other.get("/api/group").json["heartbeat"] == updated
    time[0] = updated["nextAt"]
    assert sample(other, "new-beat", time[0], heartbeatAt=time[0]).status_code == 200
    assert member(client, "4")["verdict"] is None


def test_heartbeat_gps_drives_incident_claim_and_recovery(trip):
    app, client, time = trip
    app.config["TRIP_AREA"] = (-37.14, 142.52, 1000)
    slot = client.get("/api/group").json["heartbeat"]["nextAt"]
    def beat(lat, accuracy):
        location = {"latitude": lat, "longitude": 142.52, "accuracy": accuracy, "observedAt": time[0]}
        assert sample(client, str(time[0]), time[0], location=location, heartbeatAt=time[0]).status_code == 200
        return member(client, "4")
    time[0] = slot
    outside = beat(-37.16, 20)
    assert outside["lostAssessment"] == "possibly_lost"
    assert outside["badgeVariant"] == "off_route"
    time[0] += 5 * MINUTE
    assert beat(-37.16, 20)["incidentId"] == outside["incidentId"]
    path = f"/api/incidents/{outside['incidentId']}/claim"
    assert client.post(path, json={"memberId": "3"}).status_code == 200
    time[0] += 5 * MINUTE
    uncertain = beat(-37.16, 3000)
    assert uncertain["lostAssessment"] == "possibly_lost"
    assert uncertain["claimedBy"] == "3"
    time[0] += 5 * MINUTE
    inside = beat(-37.14, 10)
    assert inside["lostAssessment"] == "within_expected_area"
    assert inside["incidentId"] is None
