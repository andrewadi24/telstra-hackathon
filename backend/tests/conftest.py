"""Shared test setup: a fresh database per test and a clock the test controls."""
import pytest

from app import create_app
from app.config import TestConfig

START = 1_800_000_000_000
MINUTE = 60_000


class Clock:
    def __init__(self):
        self.now = START

    def __call__(self):
        return self.now

    def forward(self, minutes=0, seconds=0):
        self.now += minutes * MINUTE + seconds * 1000


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def app(tmp_path, clock):
    class Config(TestConfig):
        DATABASE = str(tmp_path / "test.sqlite3")
        CLOCK = clock

    return create_app(Config)


@pytest.fixture
def client(app):
    return app.test_client()


@pytest.fixture
def register(client):
    """register("0400 000 001", "Andrew") -> (phone, headers to send as that person)."""
    def make(phone, name):
        body = {"phone": phone, "password": "secret123", "name": name}
        response = client.post("/api/auth/register", json=body)
        assert response.status_code == 201, response.json
        return response.json["phone"], {"Authorization": f"Bearer {response.json['token']}"}
    return make


class Group:
    """A group called Blue Mountains, led by Andrew, with Sam in it."""

    def __init__(self, client, register):
        self.client = client
        self.andrew, self.andrew_auth = register("0400 000 001", "Andrew Swasti")
        self.sam, self.sam_auth = register("0400 000 002", "Sam Lee")
        created = client.post("/api/groups", json={"name": "Blue Mountains"}, headers=self.andrew_auth).json
        self.id = created["id"]
        self.join_code = created["joinCode"]
        self.url = f"/api/groups/{self.id}"
        client.post("/api/groups/join", json={"joinCode": self.join_code}, headers=self.sam_auth)

    def screen(self):
        return self.client.get(self.url, headers=self.andrew_auth).json

    def member(self, phone):
        return next(m for m in self.screen()["members"] if m["phone"] == phone)

    def check_in(self, auth, **body):
        return self.client.post(f"{self.url}/check-in", headers=auth, json=body)


@pytest.fixture
def group(client, register):
    """The group before its trip has started."""
    return Group(client, register)


@pytest.fixture
def trip(client, group):
    """The same group with its trip in progress."""
    client.post(f"{group.url}/start", headers=group.andrew_auth)
    return group
