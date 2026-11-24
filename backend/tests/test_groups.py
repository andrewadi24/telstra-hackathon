from concurrent.futures import ThreadPoolExecutor

import pytest

from app import create_app
from app.config import TestConfig
from app.trip_store import DEMO_GROUP_ID, GroupNotFound, LEADER_ID, MINUTE, TripStore


@pytest.fixture
def setup(tmp_path):
    now = [1_800_000_000_000]

    class Config(TestConfig):
        TRIP_DB = tmp_path / "groups.sqlite3"
        TRIP_CLOCK = staticmethod(lambda: now[0])

    return create_app(Config), now


def test_create_join_start_and_group_isolation(setup):
    app, now = setup
    leader, friend = "a" * 32, "b" * 32
    with app.test_client() as client:
        data = {"memberId": leader, "name": "Andrew", "groupName": "Trail",
                "requestId": "1" * 32}
        created = client.post("/api/groups", json=data)
        assert created.status_code == 201
        group = created.json
        assert group["leaderId"] == leader and group["startedAt"] is None
        assert client.post("/api/groups", json=data).json == group
        assert client.post("/api/groups", json={**data, "groupName": "Different"}).status_code == 409
        assert client.post("/api/groups/join", json={"memberId": friend, "name": "Friend",
                                                     "joinCode": "ABCD0000"}).status_code == 404
        join = {"memberId": friend, "name": "Friend", "joinCode": group["joinCode"].lower()}
        assert client.post("/api/groups/join", json=join).json == group
        assert client.post("/api/groups/join", json=join).json == group
        assert client.get("/api/groups", query_string={"memberId": friend}).json["groups"] == [group]
        headers = {"X-Trip-Group-Id": group["id"], "X-Trip-Member-Id": friend}
        waiting = client.get("/api/group", headers=headers).json
        assert waiting["startedAt"] is None and len(waiting["members"]) == 2
        assert all(not member["alerts"] for member in waiting["members"])
        beat = {"id": "sample", "observedAt": now[0], "signal": "good", "battery": 90}
        assert client.post(f"/api/members/{friend}/check-ins", headers=headers, json=beat).status_code == 409
        assert client.post(f"/api/groups/{group['id']}/start", json={"memberId": friend}).status_code == 403
        now[0] += 60 * MINUTE
        waiting = client.get("/api/group", headers=headers).json
        assert all(not member["alerts"] for member in waiting["members"])
        started = client.post(f"/api/groups/{group['id']}/start", json={"memberId": leader}).json
        assert started["startedAt"] == now[0]
        assert client.post(f"/api/groups/{group['id']}/start", json={"memberId": leader}).json == started
        view = client.get("/api/group", headers=headers).json
        assert view["heartbeat"]["anchorAt"] == now[0]
        assert all(member["missedHeartbeats"] == 0 for member in view["members"])
        assert len(client.get("/api/group").json["members"]) == 7
        assert client.get("/api/group", headers={**headers, "X-Trip-Member-Id": "c" * 32}).status_code == 403
        assert client.put("/api/group/heartbeat", headers=headers,
                          json={"memberId": leader, "intervalMinutes": 2}).status_code == 403
        leader_headers = {**headers, "X-Trip-Member-Id": leader}
        assert client.put("/api/group/heartbeat", headers=leader_headers,
                          json={"memberId": leader, "intervalMinutes": 2}).status_code == 200
        assert client.get("/api/group").json["heartbeat"]["intervalMs"] == 5 * MINUTE
        beat["observedAt"] = now[0]
        assert client.post(f"/api/members/{friend}/check-ins", headers=headers, json=beat).status_code == 200
        assert client.post(f"/api/members/{leader}/check-ins", headers=headers, json=beat).status_code == 403


def test_groups_have_separate_members_and_survive_restart(setup):
    app, now = setup
    leader, friend = "a" * 32, "b" * 32
    with app.test_client() as client:
        first = client.post("/api/groups", json={"memberId": leader, "name": "Leader",
                                                 "groupName": "First"}).json
        second = client.post("/api/groups", json={"memberId": leader, "name": "Leader",
                                                  "groupName": "Second"}).json
        client.post("/api/groups/join", json={"memberId": friend, "name": "Friend",
                                               "joinCode": first["joinCode"]})
        first_headers = {"X-Trip-Group-Id": first["id"], "X-Trip-Member-Id": leader}
        second_headers = {"X-Trip-Group-Id": second["id"], "X-Trip-Member-Id": leader}
        assert len(client.get("/api/group", headers=first_headers).json["members"]) == 2
        assert len(client.get("/api/group", headers=second_headers).json["members"]) == 1
        client.post(f"/api/groups/{first['id']}/start", json={"memberId": leader})
        now[0] += 5 * MINUTE + 30_000
        assert any(m["verdict"] == "suspicious" for m in client.get("/api/group", headers=first_headers).json["members"])
        assert not client.get("/api/group", headers=second_headers).json["members"][0]["alerts"]

    class Restart(TestConfig):
        TRIP_DB = app.config["TRIP_DB"]
        TRIP_CLOCK = staticmethod(lambda: now[0])

    with create_app(Restart).test_client() as client:
        assert len(client.get("/api/groups", query_string={"memberId": leader}).json["groups"]) == 2
        assert len(client.get("/api/group", headers=first_headers).json["members"]) == 2


def test_concurrent_join_is_idempotent(setup):
    app, _ = setup
    with app.test_client() as client:
        group = client.post("/api/groups", json={"memberId": "a" * 32, "name": "Leader",
                                                  "groupName": "Trail"}).json
    data = {"memberId": "b" * 32, "name": "Friend", "joinCode": group["joinCode"]}

    def join(_):
        with app.test_client() as client:
            return client.post("/api/groups/join", json=data).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(join, range(2))) == [200, 200]
    with app.test_client() as client:
        headers = {"X-Trip-Group-Id": group["id"], "X-Trip-Member-Id": "b" * 32}
        assert len(client.get("/api/group", headers=headers).json["members"]) == 2


@pytest.mark.parametrize("active", [False, True])
def test_only_leader_can_delete_group_and_its_trip_data(setup, active):
    app, now = setup
    leader, member = "a" * 32, "b" * 32
    create = {"memberId": leader, "name": "Leader", "groupName": "Trail", "requestId": "1" * 32}
    with app.test_client() as client:
        group = client.post("/api/groups", json=create).json
        other = client.post("/api/groups", json={**create, "requestId": "2" * 32}).json
        join = {"memberId": member, "name": "Hiker", "joinCode": group["joinCode"]}
        assert client.post("/api/groups/join", json=join).status_code == 200
        path = f"/api/groups/{group['id']}"
        leader_headers = {"X-Trip-Group-Id": group["id"], "X-Trip-Member-Id": leader}
        member_headers = {**leader_headers, "X-Trip-Member-Id": member}
        beat = {"id": "sample", "observedAt": now[0], "signal": "good"}
        if active:
            assert client.post(f"{path}/start", json={"memberId": leader}).status_code == 200
            assert client.post(f"/api/members/{member}/check-ins", headers=member_headers,
                               json=beat).status_code == 200

        assert client.delete(path, json={"memberId": member}).status_code == 403
        assert client.delete(path, headers=member_headers, json={"memberId": leader}).status_code == 403
        assert client.get("/api/group", headers=member_headers).status_code == 200
        for _ in range(2):
            response = client.delete(path, headers=leader_headers, json={"memberId": leader})
            assert response.status_code == 200
            assert response.json == {"id": group["id"], "deleted": True}

        assert client.get("/api/groups", query_string={"memberId": leader}).json["groups"] == [other]
        assert client.get("/api/groups", query_string={"memberId": member}).json["groups"] == []
        assert client.get("/api/group", headers=member_headers).status_code == 404
        assert client.post("/api/groups/join", json=join).status_code == 404
        assert client.post("/api/groups", json=create).status_code == 409
        assert client.post(f"/api/members/{member}/check-ins", headers=member_headers,
                           json=beat).status_code == 404
        assert client.get("/api/group").status_code == 200

    store = app.extensions["trip_store"]
    with pytest.raises(GroupNotFound), store.transaction(group["id"]):
        pytest.fail("A stale monitoring task entered a deleted group")
    with store.transaction() as q:
        assert q("SELECT * FROM hike_group_memberships WHERE group_id=?", (group["id"],)).fetchone() is None
        assert q("SELECT name FROM sqlite_master WHERE type='table' AND substr(name,1,35)=?",
                 (f"g_{group['id']}_",)).fetchone() is None


def test_legacy_default_group_can_be_joined_and_deleted(tmp_path):
    path = tmp_path / "old-trip.sqlite3"
    now = 1_800_000_000_000
    store = TripStore(path)
    with store.transaction() as q:
        store.initialize_trip(q, now, seed=True)
        q("UPDATE hike_heartbeat SET interval_ms=?", (2 * MINUTE,))
        q("UPDATE hike_members SET name=? WHERE id=?", ("Andrew", LEADER_ID))
        q("INSERT INTO hike_checkins VALUES (?,?,?)", (LEADER_ID, "old-sample", "{}"))

    class Config(TestConfig):
        TRIP_DB = path
        TRIP_CLOCK = staticmethod(lambda: now)

    app = create_app(Config)
    phone_id = "a" * 32
    with app.test_client() as client:
        query = {"memberId": phone_id, "demoMemberId": LEADER_ID}
        default, = client.get("/api/groups", query_string=query).json["groups"]
        assert default["id"] == DEMO_GROUP_ID and default["isDefault"]
        assert default["memberId"] == default["leaderId"] == LEADER_ID
        assert len(default["joinCode"]) == 8
        headers = {"X-Trip-Group-Id": DEMO_GROUP_ID, "X-Trip-Member-Id": LEADER_ID}
        view = client.get("/api/group", headers=headers).json
        assert view["joinCode"] == default["joinCode"]
        assert view["heartbeat"]["intervalMs"] == 2 * MINUTE
        assert next(m["name"] for m in view["members"] if m["id"] == LEADER_ID) == "Andrew"
        assert client.get("/api/group").json["groupId"] == DEMO_GROUP_ID
        with store.transaction(DEMO_GROUP_ID) as q:
            assert q("SELECT sample_id FROM hike_checkins").fetchone()["sample_id"] == "old-sample"

        join = {"memberId": phone_id, "name": "New hiker", "joinCode": default["joinCode"]}
        assert client.post("/api/groups/join", json=join).json["id"] == DEMO_GROUP_ID
        joined, = client.get("/api/groups", query_string=query).json["groups"]
        assert "memberId" not in joined  # An explicit join uses the phone's own identity.
        path = f"/api/groups/{DEMO_GROUP_ID}"
        assert client.delete(path, json={"memberId": phone_id}).status_code == 403
        assert client.delete(path, json={"memberId": "3"}).status_code == 403
        assert client.delete(path, headers=headers, json={"memberId": LEADER_ID}).status_code == 200
        assert client.post("/api/groups/join", json=join).status_code == 404

    with create_app(Config).test_client() as client:
        assert client.get("/api/groups", query_string=query).json["groups"] == []
        assert client.get("/api/group").status_code == 404
