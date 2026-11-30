import pytest
from werkzeug.exceptions import BadRequest

from app.authentication import normalize_phone


@pytest.mark.parametrize("raw", [
    "0412 345 678", "0412-345-678", "0412.345.678", "(04) 1234 5678",
    "+61 412 345 678", "+61412345678", "61412345678", "+61 0412 345 678", "+61 (0) 412 345 678",
])
def test_australian_mobile_spellings_are_one_number(raw):
    assert normalize_phone(raw) == "+61412345678"


@pytest.mark.parametrize("raw, expected", [
    ("(02) 9876 5432", "+61298765432"),
    ("+1 415 555 2671", "+14155552671"),
    ("+64 21 123 4567", "+64211234567"),
])
def test_landlines_and_other_countries(raw, expected):
    assert normalize_phone(raw) == expected


@pytest.mark.parametrize("raw", [
    "", "abc", "412345678", "0412 345 67", "0412 345 6789", "0512 345 678", "0112 345 678",
    "+61412345678999", "+6141234", "+61 512 345 678", "1415555267", "+0412345678",
    "+٦١٤١٢٣٤٥٦٧٨", "０４１２３４５６７８",
])
def test_invalid_numbers_are_rejected(raw):
    with pytest.raises(BadRequest):
        normalize_phone(raw)


def test_register_login_logout(client):
    body = {"phone": "0400 000 001", "password": "secret123"}
    assert client.post("/api/auth/register", json=body).status_code == 400  # A name is required.
    assert client.post("/api/auth/register", json={**body, "name": "A", "emergencyContactPhone": "0400000001"}
                       ).status_code == 400  # Your own number is not an emergency contact.
    created = client.post("/api/auth/register", json={
        **body, "name": " Andrew ", "emergencyContactName": "Mum", "emergencyContactPhone": "0412 345 678"})
    assert created.status_code == 201
    assert created.json | {"phone": "+61400000001", "name": "Andrew", "emergencyContactName": "Mum",
                           "emergencyContactPhone": "+61412345678"} == created.json
    assert client.post("/api/auth/register", json={**body, "name": "Again"}).status_code == 409
    assert client.post("/api/auth/login", json={**body, "password": "wrong-one"}).status_code == 401

    login = client.post("/api/auth/login", json=body).json
    assert login["name"] == "Andrew" and login["token"] != created.json["token"]
    auth = {"Authorization": f"Bearer {login['token']}"}
    assert client.get("/api/me", headers=auth).status_code == 200
    assert client.post("/api/auth/logout", headers=auth).json == {"loggedOut": True}
    assert client.get("/api/me", headers=auth).status_code == 401
    assert client.post("/api/auth/logout", headers={"Authorization": "Bearer made-up"}).status_code == 401


def test_profile(client, register):
    sam, auth = register("0400 000 002", "Sam Lee")
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/me", headers=auth).json == {
        "phone": sam, "name": "Sam Lee", "emergencyContactName": None, "emergencyContactPhone": None}
    changed = client.patch("/api/me", headers=auth, json={
        "name": "Samuel Lee", "emergencyContactName": "Dad", "emergencyContactPhone": "0412 345 678"}).json
    assert changed == {"phone": sam, "name": "Samuel Lee", "emergencyContactName": "Dad",
                       "emergencyContactPhone": "+61412345678"}
    cleared = client.patch("/api/me", headers=auth, json={"emergencyContactPhone": None}).json
    assert cleared["emergencyContactPhone"] is None
    for bad in ({}, {"name": ""}, {"emergencyContactPhone": "123"}, {"emergencyContactPhone": sam}):
        assert client.patch("/api/me", headers=auth, json=bad).status_code == 400
