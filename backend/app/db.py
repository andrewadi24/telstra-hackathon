"""The SQLite database: one file, opened for each request.

All times are Unix milliseconds. Phone numbers are stored as +61412345678.
"""
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from flask import current_app

SCHEMA = """
CREATE TABLE IF NOT EXISTS hike_users (
    phone           TEXT PRIMARY KEY,
    password_hash   TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    name            TEXT NOT NULL DEFAULT '',
    emergency_name  TEXT,
    emergency_phone TEXT
);
CREATE TABLE IF NOT EXISTS hike_sessions (        -- one row per login
    token_hash TEXT PRIMARY KEY,
    phone      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hike_push_tokens (     -- one row per device
    token   TEXT PRIMARY KEY,
    phone   TEXT NOT NULL,
    session TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trip_groups (          -- a group is one trip
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    join_code        TEXT NOT NULL UNIQUE,
    leader_phone     TEXT NOT NULL,
    check_in_minutes INTEGER NOT NULL DEFAULT 5,
    started_at       INTEGER,                     -- NULL until the leader starts the trip
    ended_at         INTEGER                      -- NULL until the leader ends it
);
CREATE TABLE IF NOT EXISTS trip_members (         -- one row per person per trip
    group_id           TEXT NOT NULL,
    phone              TEXT NOT NULL,
    last_check_in_at   INTEGER,
    battery            INTEGER,                   -- 0-100, from the last check-in
    signal             TEXT NOT NULL DEFAULT 'unavailable', -- good, fair, weak, none or unavailable (status.signal_tier)
    signal_source      TEXT,                      -- telephony (the radio reading) or phone (its network state)
    telephony          TEXT,                      -- the phone's radio reading as JSON, or NULL
    charging           INTEGER,                   -- 1 plugged in, 0 on battery, NULL not reported
    low_power_mode     INTEGER,                   -- 1 battery saver on, 0 off, NULL not reported
    latitude           REAL,                      -- last known position
    longitude          REAL,
    location_at        INTEGER,                   -- when that position was recorded
    location_accuracy  REAL,                      -- its radius of uncertainty in metres, or NULL
    lost_connection_at INTEGER,                   -- set by Telstra's webhook, cleared by a check-in
    excused_until      INTEGER,                   -- extra time to check in after server downtime
    first_missed_at    INTEGER,                   -- original missed deadline when it shifts during the same incident
    last_missed_since  INTEGER,                   -- original deadline for the last resolved missed check-in
    last_reconnected_at INTEGER,                  -- server time when the hiker reconnected
    PRIMARY KEY (group_id, phone)
);
CREATE TABLE IF NOT EXISTS trip_alerts (          -- alerts already raised, so none is raised twice
    group_id      TEXT NOT NULL,
    phone         TEXT NOT NULL,                  -- the member the alert is about
    type          TEXT NOT NULL,                  -- reminder, group or leader_escalation
    problem_since INTEGER NOT NULL,               -- when that member became unreachable
    sent_at       INTEGER NOT NULL,               -- when processed, including when no device was eligible
    delivery_state TEXT,                          -- leader escalation delivery, NULL for older alerts
    PRIMARY KEY (group_id, phone, type, problem_since)
);
CREATE TABLE IF NOT EXISTS push_outbox (          -- alert pushes not yet confirmed (push.py)
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id        TEXT NOT NULL,                 -- these four name the alert, as in trip_alerts
    phone           TEXT NOT NULL,
    type            TEXT NOT NULL,
    problem_since   INTEGER NOT NULL,
    recipient       TEXT NOT NULL,                 -- who the push is for
    token           TEXT NOT NULL,                 -- their device
    message         TEXT NOT NULL,                 -- the Expo message as JSON
    created_at      INTEGER NOT NULL,
    next_attempt_at INTEGER NOT NULL,              -- when to send it, or to ask for its receipt
    attempts        INTEGER NOT NULL DEFAULT 0,
    ticket_id       TEXT                           -- set once Expo has accepted it
);
CREATE TABLE IF NOT EXISTS server_state (         -- facts the server keeps about itself
    key   TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);
"""

# Columns added after the first version of the schema, for databases created before them.
ADDED_COLUMNS = {"trip_members": {"signal_source": "TEXT", "telephony": "TEXT",
                                  "charging": "INTEGER", "low_power_mode": "INTEGER",
                                  "location_accuracy": "REAL", "excused_until": "INTEGER",
                                  "first_missed_at": "INTEGER", "last_missed_since": "INTEGER",
                                  "last_reconnected_at": "INTEGER"},
                 "trip_alerts": {"delivery_state": "TEXT"}}

# Tables from the earlier design. Their data cannot be read by this version.
OLD_TABLES = ("hike_groups", "hike_group_memberships", "hike_deleted_groups", "hike_push_sent")


class Database:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.transaction() as q:
            for statement in SCHEMA.split(";"):
                q(statement)
            for table, columns in ADDED_COLUMNS.items():
                have = {row["name"] for row in q(f"PRAGMA table_info({table})").fetchall()}
                for column, kind in columns.items():
                    if column not in have:
                        q(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
            old = [row["name"] for row in q("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
                   if row["name"] in OLD_TABLES or row["name"].startswith("g_")]
            for table in old:
                q(f'DROP TABLE "{table}"')

    @contextmanager
    def transaction(self):
        """Use as `with db().transaction() as q:` then `q("SELECT ...", (value,))`.

        Everything inside is saved together at the end, or not at all if an error is raised.
        """
        connection = sqlite3.connect(self.path, timeout=10)
        connection.row_factory = sqlite3.Row
        try:
            connection.execute("BEGIN IMMEDIATE")  # One writer at a time.
            yield connection.execute
            connection.commit()
        finally:
            connection.close()


def db():
    return current_app.extensions["db"]


def now_ms():
    return current_app.config["CLOCK"]()


def system_clock():
    return time.time_ns() // 1_000_000
