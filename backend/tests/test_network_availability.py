"""The network availability proxy against a simulated Telstra."""
from unittest.mock import Mock

import pytest
import requests

from app.network_availability import UPSTREAM_SLOTS

URL = "/api/network-availability?suburb=Darley&state=vic&postcode=3340"
LISTS = ("past", "current", "near_future", "far_future")
EVENT = {
    "state": "VIC", "suburb": "DARLEY", "postcode": "3340",
    "start_timestamp": "2025-10-07 06:30:00 Australia/Melbourne", "end_timestamp": None,
    "root_cause": "Planned Maintenance", "duration": 604800, "description": "Calls may fail.",
    "is_planned": True, "technology": "4G",
    "affected_area": "MULTIPOLYGON(((144.96 -37.82,144.97 -37.82,144.97 -37.81,144.96 -37.82)))",
}


def reply(status=200, body=None):
    return Mock(status_code=status, json=Mock(return_value=body))


def outages(**lists):
    return {"correlation-id": "x", "status": 200, "timeStamp": 1,
            **{name: lists.get(name, []) for name in LISTS}}


def token(name="token-1"):
    return reply(body={"access_token": name, "expires_in": 3600})


class Telstra:
    def __init__(self, monkeypatch):
        self.post = Mock(return_value=token())
        self.get = Mock(return_value=reply(body=outages()))
        monkeypatch.setattr("app.network_availability.requests.post", self.post)
        monkeypatch.setattr("app.network_availability.requests.get", self.get)


@pytest.fixture
def telstra(app, monkeypatch):
    app.config.update(TELSTRA_CLIENT_ID="test-id", TELSTRA_CLIENT_SECRET="test-secret")
    return Telstra(monkeypatch)


@pytest.fixture
def auth(register):
    return register("0400 000 001", "Andrew")[1]


def test_it_logs_in_and_sends_what_telstra_requires(app, client, auth, telstra):
    assert client.get(URL, headers=auth).status_code == 200
    assert telstra.post.call_args.args[0] == app.config["TELSTRA_TOKEN_URL"]
    assert telstra.post.call_args.kwargs["data"] == {
        "client_id": "test-id", "client_secret": "test-secret", "grant_type": "client_credentials",
        "scope": "iot-naap-network-availability:read"}
    sent = telstra.get.call_args.kwargs
    assert sent["params"] == {"suburb": "Darley", "state": "VIC", "postcode": "3340"}
    headers = sent["headers"]
    assert headers["Authorization"] == "Bearer token-1"
    assert headers["Accept"] == headers["Content-Type"] == "application/json"
    assert (headers["Accept-Charset"], headers["Content-Language"]) == ("utf-8", "en-au")
    assert len(headers["Correlation-Id"]) == 36 and headers["Correlation-Id"][14] == "4"
    assert sent["timeout"] > 0 and telstra.post.call_args.kwargs["timeout"] > 0


def test_it_returns_events_in_the_app_shape(client, auth, telstra, clock):
    telstra.get.return_value = reply(body=outages(
        past=[EVENT], current=[EVENT],
        near_future=[{"is_planned": False, "end_timestamp": "2025-10-01 20:00:00 Australia/Melbourne"}]))
    body = client.get(URL, headers=auth).json
    assert body["checkedAt"] == clock.now
    assert "past" not in body and body["scheduled"] == []
    assert body["current"] == [{
        "startsAt": 1759779000000, "endsAt": None, "planned": True, "technology": "4G",
        "cause": "Planned Maintenance", "description": "Calls may fail.",
        "area": [[[[144.96, -37.82], [144.97, -37.82], [144.97, -37.81], [144.96, -37.82]]]]}]
    assert body["upcoming"][0]["endsAt"] == 1759312800000
    assert body["upcoming"][0]["planned"] is False and body["upcoming"][0]["area"] is None


@pytest.mark.parametrize("area", [
    "MULTIPOLYGON EMPTY", "POINT(144 -37)", "MULTIPOLYGON(((144 -37,145 -37)))",
    "MULTIPOLYGON(((200 -37,201 -37,201 -36,200 -37)))", "MULTIPOLYGON(((a b)))", "MULTIPOLYGON((()", 5])
def test_an_unreadable_area_is_left_out(client, auth, telstra, area):
    telstra.get.return_value = reply(body=outages(current=[{**EVENT, "affected_area": area}]))
    assert client.get(URL, headers=auth).json["current"][0]["area"] is None


def test_an_area_may_have_spaces_several_polygons_and_holes(client, auth, telstra):
    ring = "(1 1, 2 1, 2 2, 1 1)"
    wkt = f"MULTIPOLYGON ( ({ring}, {ring}), ({ring}) )"
    telstra.get.return_value = reply(body=outages(current=[{**EVENT, "affected_area": wkt}]))
    area = client.get(URL, headers=auth).json["current"][0]["area"]
    assert [len(rings) for rings in area] == [2, 1]


def test_answers_and_tokens_are_reused_until_they_expire(client, auth, telstra, clock):
    client.get(URL, headers=auth)
    client.get(URL.replace("Darley", "darley"), headers=auth)
    assert telstra.get.call_count == 1
    client.get(URL.replace("Darley", "Coimadai"), headers=auth)
    assert (telstra.get.call_count, telstra.post.call_count) == (2, 1)
    clock.forward(minutes=5)
    client.get(URL, headers=auth)
    assert (telstra.get.call_count, telstra.post.call_count) == (3, 1)
    clock.forward(minutes=55)
    client.get(URL, headers=auth)
    assert telstra.post.call_count == 2


def test_a_revoked_token_is_replaced_once(client, auth, telstra):
    telstra.post.side_effect = [token("old"), token("new")]
    telstra.get.side_effect = [reply(401, {}), reply(body=outages())]
    assert client.get(URL, headers=auth).status_code == 200
    assert telstra.get.call_args.kwargs["headers"]["Authorization"] == "Bearer new"


@pytest.mark.parametrize("upstream, expected", [
    (reply(400, {"errors": [{"code": "FIELD_INVALID"}]}), 502), (reply(401, {}), 502),
    (reply(403, None), 502), (reply(429, {}), 503), (reply(500, "oops"), 502),
    (reply(body={}), 502), (reply(body=[]), 502), (reply(body=outages(current=["x"])), 502),
    (Mock(status_code=200, json=Mock(side_effect=ValueError)), 502)])
def test_a_failed_check_is_an_error_never_an_empty_report(client, auth, telstra, upstream, expected):
    telstra.get.return_value = upstream
    response = client.get(URL, headers=auth)
    assert response.status_code == expected and response.json["error"]
    # The failure was not remembered.
    telstra.get.return_value = reply(body=outages())
    assert client.get(URL, headers=auth).status_code == 200


@pytest.mark.parametrize("login", [reply(401, {}), reply(body={}), reply(body=None)])
def test_a_refused_login_is_a_502(client, auth, telstra, login):
    telstra.post.return_value = login
    assert client.get(URL, headers=auth).status_code == 502
    telstra.get.assert_not_called()


@pytest.mark.parametrize("failure", [requests.ConnectionError, requests.Timeout])
@pytest.mark.parametrize("step", ["post", "get"])
def test_an_unreachable_telstra_is_a_502(client, auth, telstra, failure, step):
    getattr(telstra, step).side_effect = failure("down")
    response = client.get(URL, headers=auth)
    assert response.status_code == 502 and response.json["error"]


def test_it_refuses_more_requests_when_every_slot_is_busy(app, client, auth, telstra):
    client.get(URL, headers=auth)
    slots = app.extensions["network_availability"].slots
    for _ in range(UPSTREAM_SLOTS):
        assert slots.acquire(blocking=False)
    assert client.get(URL.replace("Darley", "Coimadai"), headers=auth).status_code == 503
    assert client.get(URL, headers=auth).status_code == 200  # Remembered answers still work.


def test_a_failure_frees_its_slot(client, auth, telstra):
    telstra.get.side_effect = requests.Timeout("slow")
    for _ in range(UPSTREAM_SLOTS + 1):
        assert client.get(URL, headers=auth).status_code == 502


@pytest.mark.parametrize("query", [
    "state=VIC&postcode=3340", "suburb=Darley&postcode=3340", "suburb=Darley&state=VIC",
    "suburb=Darley&state=XYZ&postcode=3340", "suburb=Darley&state=VIC&postcode=334",
    f"suburb={'a' * 81}&state=VIC&postcode=3340"])
def test_it_checks_the_query_before_calling_telstra(client, auth, telstra, query):
    assert client.get(f"/api/network-availability?{query}", headers=auth).status_code == 400
    telstra.post.assert_not_called()


def test_it_needs_a_login(client, telstra):
    assert client.get(URL).status_code == 401
    telstra.post.assert_not_called()


def test_it_says_when_it_is_not_configured(client, auth, monkeypatch):
    telstra = Telstra(monkeypatch)
    response = client.get(URL, headers=auth)
    assert response.status_code == 503 and "not configured" in response.json["error"]
    telstra.post.assert_not_called()
