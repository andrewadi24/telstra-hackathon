"""Accounts: register, login, logout and the user's profile, stored in SQLite.

Passwords are stored only as hashes. Login returns a random session token; the
app sends it as "Authorization: Bearer <token>". Only a hash of the token is
stored, so a copy of the database cannot be used to log in.
"""
import hashlib
import re
import secrets
import sqlite3

from flask import Blueprint, current_app, jsonify, request
from werkzeug.exceptions import BadRequest, Conflict, Unauthorized
from werkzeug.security import check_password_hash, generate_password_hash

SESSION_DAYS = 30

auth = Blueprint("auth", __name__)


def store():
    return current_app.extensions["trip_store"]


def now_ms():
    return current_app.config["TRIP_CLOCK"]()


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def normalize_phone(raw):
    """Return the number in +E.164 form, so each person has exactly one spelling.

    Australian numbers are accepted as 0412 345 678, 61412345678, +61 412 345 678
    or +61 (0) 412 345 678, and all become +61412345678. They must be a mobile (4)
    or landline (2, 3, 7, 8) with 9 digits after +61. Other countries need a +.
    """
    phone = re.sub(r"[\s\-().]", "", raw)
    if re.fullmatch(r"0[0-9]{9}", phone):  # Local form: 0412345678
        phone = "+61" + phone[1:]
    elif phone.startswith("61"):  # Country code without the +
        phone = "+" + phone
    if phone.startswith("+610"):  # Trunk 0 kept after +61
        phone = "+61" + phone[4:]

    if phone.startswith("+61"):
        if not re.fullmatch(r"\+61[23478][0-9]{8}", phone):
            raise BadRequest("Enter an Australian mobile or landline, like 0412 345 678.")
    elif not re.fullmatch(r"\+[1-9][0-9]{7,14}", phone):
        raise BadRequest("Enter a phone number like 0412 345 678, or +<country code> for other countries.")
    return phone


def json_body():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def profile_changes(data, name_required=False):
    """Validated profile columns from a request body. Only the fields that were sent."""
    changes = {}
    if "name" in data or name_required:
        name = data.get("name")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
            raise BadRequest("Enter your name (1 to 80 characters).")
        changes["name"] = name.strip()
    if "emergencyContactName" in data:
        contact = data["emergencyContactName"]
        if contact is not None and (not isinstance(contact, str) or len(contact.strip()) > 80):
            raise BadRequest("The emergency contact's name can be up to 80 characters.")
        changes["emergency_name"] = (contact or "").strip() or None
    if "emergencyContactPhone" in data:
        number = data["emergencyContactPhone"]
        if number is not None and not isinstance(number, str):
            raise BadRequest("Enter the emergency contact's phone number.")
        changes["emergency_phone"] = normalize_phone(number) if number else None
    return changes


def profile(q, phone):
    row = q("SELECT name, emergency_name, emergency_phone FROM hike_users WHERE phone=?", (phone,)).fetchone()
    return {"phone": phone, "name": row["name"], "emergencyContactName": row["emergency_name"],
            "emergencyContactPhone": row["emergency_phone"]}


def credentials():
    data = json_body()
    phone, password = data.get("phone"), data.get("password")
    if not isinstance(phone, str):
        raise BadRequest("Phone number is required.")
    if not isinstance(password, str) or len(password) < 6:
        raise BadRequest("Password must be at least 6 characters.")
    return normalize_phone(phone), password


def bearer_token():
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer ") or not header[7:].strip():
        raise Unauthorized("Send the token as 'Authorization: Bearer <token>'.")
    return header[7:].strip()


def current_phone():
    """The logged-in phone number for the request's bearer token. Raises 401 if missing, wrong or expired."""
    token = bearer_token()
    with store().transaction() as q:
        row = q("SELECT phone FROM hike_sessions WHERE token_hash=? AND expires_at>?",
                (hash_token(token), now_ms())).fetchone()
    if not row:
        raise Unauthorized("This token is invalid or has expired. Log in again.")
    return row["phone"]


def start_session(q, phone):
    """Create a session in the open transaction and return the login response body."""
    token = secrets.token_urlsafe(32)
    now = now_ms()
    expires = now + SESSION_DAYS * 24 * 60 * 60 * 1000
    q("DELETE FROM hike_sessions WHERE expires_at <= ?", (now,))
    q("DELETE FROM hike_push_tokens WHERE session NOT IN (SELECT token_hash FROM hike_sessions)")
    q("INSERT INTO hike_sessions (token_hash, phone, created_at, expires_at) VALUES (?,?,?,?)",
      (hash_token(token), phone, now, expires))
    return {"token": token, "phone": phone, "expiresAt": expires}


@auth.post("/auth/register")
def register():
    """Create the account and log in straight away."""
    phone, password = credentials()
    details = profile_changes(json_body(), name_required=True)
    if details.get("emergency_phone") == phone:
        raise BadRequest("The emergency contact must be someone else.")
    try:
        with store().transaction() as q:
            q("""INSERT INTO hike_users (phone, password_hash, created_at, name, emergency_name, emergency_phone)
                 VALUES (?,?,?,?,?,?)""",
              (phone, generate_password_hash(password), now_ms(), details["name"],
               details.get("emergency_name"), details.get("emergency_phone")))
            session = {**profile(q, phone), **start_session(q, phone)}
    except sqlite3.IntegrityError:
        raise Conflict("This phone number is already registered.")
    return jsonify(session), 201


@auth.post("/auth/login")
def login():
    phone, password = credentials()
    with store().transaction() as q:
        user = q("SELECT password_hash FROM hike_users WHERE phone=?", (phone,)).fetchone()
        if not user or not check_password_hash(user["password_hash"], password):
            raise Unauthorized("Wrong phone number or password.")
        session = {**profile(q, phone), **start_session(q, phone)}
    return jsonify(session)


@auth.post("/auth/logout")
def logout():
    current_phone()  # 401 unless the token is a live session.
    session = hash_token(bearer_token())
    with store().transaction() as q:
        q("DELETE FROM hike_sessions WHERE token_hash=?", (session,))
        q("DELETE FROM hike_push_tokens WHERE session=?", (session,))  # Stop pushes to this device.
    return jsonify(loggedOut=True)


@auth.get("/me")
def get_profile():
    phone = current_phone()
    with store().transaction() as q:
        return jsonify(profile(q, phone))


@auth.patch("/me")
def update_profile():
    """Change the name or emergency contact. Send only the fields to change; null clears a contact field."""
    phone = current_phone()
    changes = profile_changes(json_body())
    if not changes:
        raise BadRequest("Send name, emergencyContactName or emergencyContactPhone.")
    if changes.get("emergency_phone") == phone:
        raise BadRequest("The emergency contact must be someone else.")
    with store().transaction() as q:
        for column, value in changes.items():  # Column names come from profile_changes, not the request.
            q(f"UPDATE hike_users SET {column}=? WHERE phone=?", (value, phone))
        if "name" in changes:
            store().rename_member(q, phone, changes["name"])
        return jsonify(profile(q, phone))
