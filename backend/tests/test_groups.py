from concurrent.futures import ThreadPoolExecutor

import pytest

from app import create_app
from app.authentication import start_session
from app.config import TestConfig
from app.trip_store import DEMO_GROUP_ID, GroupNotFound, LEADER_PHONE, MINUTE, TripStore


@pytest.fixture
def setup(tmp_path):
    now = [1_800_000_000_000]

    class Config(TestConfig):
        TRIP_DB = tmp_path / "groups.sqlite3"
        TRIP_CLOCK = staticmethod(lambda: now[0])

    return create_app(Config), now


def sign_in(client, phone, name="Hiker"):
    """Register (which logs in). Returns the stored phone number and the auth header."""
    session = client.post("/api/auth/register", json={"phone": phone, "password": "secret123", "name": name}).json
    return session["phone"], {"Authorization": f"Bearer {session['token']}"}


def trip(group, path=""):
    """URL of a trip: trip(group) or trip(group, "/check-in")."""
    return f"/api/groups/{group if isinstance(group, str) else group['id']}{path}"


def test_groups_need_a_token(setup):
    app, _ = setup
    with app.test_client() as client:
        assert client.get("/api/groups").status_code == 401
        assert client.get("/api/groups", headers={"Authorization": "Bearer wrong"}).status_code == 401
        assert client.post("/api/groups", json={"groupName": "Trail"}).status_code == 401
        assert client.post("/api/groups/join", json={"joinCode": "ABCD0000"}).status_code == 401
        assert client.get(trip(DEMO_GROUP_ID)).status_code == 401
        # A browser's CORS preflight carries no token and must not be rejected.
        preflight = client.options(trip(DEMO_GROUP_ID), headers={
            "Origin": "http://localhost:8081", "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization"})
        assert preflight.status_code == 200
        _, auth = sign_in(client, "+61400000001")
        assert client.get("/api/groups", headers=auth).status_code == 200
        login = client.post("/api/auth/login", json={"phone": "0400000001", "password": "secret123"}).json
        assert client.get("/api/groups", headers={"Authorization": f"Bearer {login['token']}"}).status_code == 200
        client.post("/api/auth/logout", headers=auth)
        assert client.get("/api/groups", headers=auth).status_code == 401


def test_create_join_start_and_group_isolation(setup):
    app, now = setup
    with app.test_client() as client:
        leader, leader_auth = sign_in(client, "+61400000001")
        friend, friend_auth = sign_in(client, "+61400000002")
        _, stranger_auth = sign_in(client, "+61400000003")
        data = {"groupName": "Trail", "requestId": "1" * 32}
        created = client.post("/api/groups", json=data, headers=leader_auth)
        assert created.status_code == 201
        group = created.json
        assert group["leaderId"] == leader and group["startedAt"] is None
        assert client.post("/api/groups", json=data, headers=leader_auth).json == group
        assert client.post("/api/groups", json={**data, "groupName": "Different"},
                           headers=leader_auth).status_code == 409
        assert client.post("/api/groups/join", headers=friend_auth,
                           json={"joinCode": "ABCD0000"}).status_code == 404
        join = {"joinCode": group["joinCode"].lower()}
        assert client.post("/api/groups/join", json=join, headers=friend_auth).json == group
        assert client.post("/api/groups/join", json=join, headers=friend_auth).json == group
        assert client.get("/api/groups", headers=friend_auth).json["groups"] == [group]

        waiting = client.get(trip(group), headers=friend_auth).json
        assert waiting["startedAt"] is None and len(waiting["members"]) == 2
        assert all(not member["alerts"] for member in waiting["members"])
        beat = {"id": "sample", "observedAt": now[0], "signal": "good", "battery": 90}
        assert client.post(trip(group, "/check-in"), headers=friend_auth, json=beat).status_code == 409
        assert client.post(f"/api/groups/{group['id']}/start", headers=friend_auth).status_code == 403
        now[0] += 60 * MINUTE
        waiting = client.get(trip(group), headers=friend_auth).json
        assert all(not member["alerts"] for member in waiting["members"])
        started = client.post(f"/api/groups/{group['id']}/start", headers=leader_auth).json
        assert started["startedAt"] == now[0]
        assert client.post(f"/api/groups/{group['id']}/start", headers=leader_auth).json == started
        view = client.get(trip(group), headers=friend_auth).json
        assert view["heartbeat"]["anchorAt"] == now[0]
        assert all(member["missedHeartbeats"] == 0 for member in view["members"])

        # Not a member: neither this group nor the demo group.
        assert client.get(trip(group), headers=stranger_auth).status_code == 403
        assert client.get(trip(DEMO_GROUP_ID), headers=stranger_auth).status_code == 403

        assert client.put(trip(group, "/check-in-interval"), headers=friend_auth,
                          json={"intervalMinutes": 2}).status_code == 403
        assert client.put(trip(group, "/check-in-interval"), headers=leader_auth,
                          json={"intervalMinutes": 2}).status_code == 200
        beat["observedAt"] = now[0]
        assert client.post(trip(group, "/check-in"), headers=friend_auth, json=beat).status_code == 200
        checked_in = client.get(trip(group), headers=leader_auth).json["members"]
        assert next(m for m in checked_in if m["id"] == friend)["telemetry"]["battery"] == 90


def test_groups_have_separate_members_and_survive_restart(setup):
    app, now = setup
    with app.test_client() as client:
        _, leader_auth = sign_in(client, "+61400000001")
        _, friend_auth = sign_in(client, "+61400000002")
        first = client.post("/api/groups", json={"groupName": "First"},
                            headers=leader_auth).json
        second = client.post("/api/groups", json={"groupName": "Second"},
                             headers=leader_auth).json
        client.post("/api/groups/join", json={"joinCode": first["joinCode"]},
                    headers=friend_auth)
        assert len(client.get(trip(first), headers=leader_auth).json["members"]) == 2
        assert len(client.get(trip(second), headers=leader_auth).json["members"]) == 1
        client.post(f"/api/groups/{first['id']}/start", headers=leader_auth)
        now[0] += 5 * MINUTE + 30_000
        assert any(m["verdict"] == "suspicious" for m in client.get(trip(first), headers=leader_auth).json["members"])
        assert not client.get(trip(second), headers=leader_auth).json["members"][0]["alerts"]

    class Restart(TestConfig):
        TRIP_DB = app.config["TRIP_DB"]
        TRIP_CLOCK = staticmethod(lambda: now[0])

    with create_app(Restart).test_client() as client:
        assert len(client.get("/api/groups", headers=leader_auth).json["groups"]) == 2
        assert len(client.get(trip(first), headers=leader_auth).json["members"]) == 2


def test_concurrent_join_is_idempotent(setup):
    app, _ = setup
    with app.test_client() as client:
        _, leader_auth = sign_in(client, "+61400000001")
        _, friend_auth = sign_in(client, "+61400000002")
        group = client.post("/api/groups", json={"groupName": "Trail"},
                            headers=leader_auth).json
    data = {"joinCode": group["joinCode"]}

    def join(_):
        with app.test_client() as client:
            return client.post("/api/groups/join", json=data, headers=friend_auth).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(join, range(2))) == [200, 200]
    with app.test_client() as client:
        assert len(client.get(trip(group), headers=friend_auth).json["members"]) == 2


@pytest.mark.parametrize("active", [False, True])
def test_only_leader_can_delete_group_and_its_trip_data(setup, active):
    app, now = setup
    create = {"groupName": "Trail", "requestId": "1" * 32}
    with app.test_client() as client:
        _, leader_auth = sign_in(client, "+61400000001")
        member, member_auth = sign_in(client, "+61400000002")
        group = client.post("/api/groups", json=create, headers=leader_auth).json
        other = client.post("/api/groups", json={**create, "requestId": "2" * 32}, headers=leader_auth).json
        join = {"joinCode": group["joinCode"]}
        assert client.post("/api/groups/join", json=join, headers=member_auth).status_code == 200
        path = f"/api/groups/{group['id']}"
        beat = {"id": "sample", "observedAt": now[0], "signal": "good"}
        if active:
            assert client.post(f"{path}/start", headers=leader_auth).status_code == 200
            assert client.post(trip(group, "/check-in"), headers=member_auth,
                               json=beat).status_code == 200

        assert client.delete(path).status_code == 401
        assert client.delete(path, headers=member_auth).status_code == 403
        assert client.get(trip(group), headers=member_auth).status_code == 200
        for _ in range(2):
            response = client.delete(path, headers=leader_auth)
            assert response.status_code == 200
            assert response.json == {"id": group["id"], "deleted": True}

        assert client.get("/api/groups", headers=leader_auth).json["groups"] == [other]
        assert client.get("/api/groups", headers=member_auth).json["groups"] == []
        assert client.get(trip(group), headers=member_auth).status_code == 404
        assert client.post("/api/groups/join", json=join, headers=member_auth).status_code == 404
        assert client.post("/api/groups", json=create, headers=leader_auth).status_code == 409
        assert client.post(trip(group, "/check-in"), headers=member_auth,
                           json=beat).status_code == 404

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
        q("UPDATE hike_members SET name=? WHERE id=?", ("Andrew", LEADER_PHONE))
        q("INSERT INTO hike_checkins VALUES (?,?,?)", (LEADER_PHONE, "old-sample", "{}"))

    class Config(TestConfig):
        TRIP_DB = path
        TRIP_CLOCK = staticmethod(lambda: now)

    app = create_app(Config)
    # The demo leader has no password, so give them a session directly.
    with app.app_context(), store.transaction() as q:
        demo_leader = {"Authorization": f"Bearer {start_session(q, LEADER_PHONE)['token']}"}
    with app.test_client() as client:
        default, = client.get("/api/groups", headers=demo_leader).json["groups"]
        assert default["id"] == DEMO_GROUP_ID and default["isDefault"]
        assert default["leaderId"] == LEADER_PHONE
        assert len(default["joinCode"]) == 8
        view = client.get(trip(DEMO_GROUP_ID), headers=demo_leader).json
        assert view["joinCode"] == default["joinCode"]
        assert view["heartbeat"]["intervalMs"] == 2 * MINUTE
        assert next(m["name"] for m in view["members"] if m["id"] == LEADER_PHONE) == "Andrew"
        with store.transaction(DEMO_GROUP_ID) as q:
            assert q("SELECT sample_id FROM hike_checkins").fetchone()["sample_id"] == "old-sample"

        _, auth = sign_in(client, "+61400000001")
        assert client.get(trip(DEMO_GROUP_ID), headers=auth).status_code == 403
        join = {"joinCode": default["joinCode"]}
        assert client.post("/api/groups/join", json=join, headers=auth).json["id"] == DEMO_GROUP_ID
        joined, = client.get("/api/groups", headers=auth).json["groups"]
        assert joined["id"] == DEMO_GROUP_ID
        assert len(client.get(trip(DEMO_GROUP_ID), headers=auth).json["members"]) == 8
        path = f"/api/groups/{DEMO_GROUP_ID}"
        assert client.delete(path, headers=auth).status_code == 403
        assert client.delete(path, headers=demo_leader).status_code == 200
        assert client.post("/api/groups/join", json=join, headers=auth).status_code == 404

    with create_app(Config).test_client() as client:
        assert client.get("/api/groups", headers=auth).json["groups"] == []
        assert client.get(trip(DEMO_GROUP_ID), headers=auth).status_code == 404


def test_old_demo_group_with_numeric_ids_is_reseeded_with_phones(tmp_path):
    path = tmp_path / "old.sqlite3"
    now = 1_800_000_000_000

    class Config(TestConfig):
        TRIP_DB = path
        TRIP_CLOCK = staticmethod(lambda: now)

    app = create_app(Config)
    store = app.extensions["trip_store"]
    with store.transaction() as q:  # Make it look like a database from before phone IDs.
        q("UPDATE hike_groups SET leader_id='4' WHERE id=?", (DEMO_GROUP_ID,))
        TripStore.group_query(q, DEMO_GROUP_ID)("UPDATE hike_members SET id='4' WHERE id=?", (LEADER_PHONE,))

    app = create_app(Config)
    with app.app_context(), store.transaction() as q:
        demo_leader = {"Authorization": f"Bearer {start_session(q, LEADER_PHONE)['token']}"}
    with app.test_client() as client:
        view = client.get(trip(DEMO_GROUP_ID), headers=demo_leader).json
        assert view["leaderId"] == LEADER_PHONE
        assert all(member["id"].startswith("+61") for member in view["members"])
