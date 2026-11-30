"""Contract for the Telstra location proxy using a simulated upstream service."""
from unittest.mock import Mock

import pytest
import requests


@pytest.fixture(autouse=True)
def location_token(app):
    app.config["TELSTRA_LOCATION_TOKEN"] = "sandbox-test-token"


def test_location_relays_success(client, monkeypatch):
    payload = {"area": {"center": {"latitude": -37.81, "longitude": 144.96}}}
    upstream = Mock(return_value=Mock(status_code=200, json=lambda: payload))
    monkeypatch.setattr("app.routes.requests.post", upstream)
    response = client.get("/api/location/+61400000001")
    assert response.status_code == 200
    assert response.json == payload
    assert upstream.call_args.kwargs["headers"]["Authorization"] == "Bearer sandbox-test-token"


def test_location_skips_upstream_when_the_token_is_missing(app, client, monkeypatch):
    app.config["TELSTRA_LOCATION_TOKEN"] = ""
    upstream = Mock()
    monkeypatch.setattr("app.routes.requests.post", upstream)
    response = client.get("/api/location/+61400000001")
    assert response.status_code == 503
    assert response.is_json
    upstream.assert_not_called()


def test_location_sets_a_finite_upstream_timeout(client, monkeypatch):
    upstream = Mock(return_value=Mock(status_code=200, json=lambda: {}))
    monkeypatch.setattr("app.routes.requests.post", upstream)
    assert client.get("/api/location/+61400000001").status_code == 200
    timeout = upstream.call_args.kwargs.get("timeout")
    limits = timeout if isinstance(timeout, tuple) else (timeout,)
    assert all(isinstance(limit, (int, float)) and 0 < limit < float("inf") for limit in limits)


@pytest.mark.parametrize("failure", [requests.ConnectionError, requests.Timeout])
def test_location_reports_upstream_outage_as_json(app, client, monkeypatch, failure):
    # Observe the HTTP response the mobile client would actually receive.
    app.config["PROPAGATE_EXCEPTIONS"] = False
    monkeypatch.setattr("app.routes.requests.post", Mock(side_effect=failure("Telstra unavailable")))
    response = client.get("/api/location/+61400000001")
    assert response.status_code == 502
    assert response.is_json and response.json.get("error")
