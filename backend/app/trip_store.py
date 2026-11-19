"""Storage for the local demo or a configured Supabase Postgres database."""
import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from .telstra_mock import initial_evidence

LEADER_ID = "4"
ROSTER = [
    ("1", "Sam Lee", "SL", 18, "good"),
    ("2", "Priya Nair", "PN", 22, "fair"),
    ("3", "Josh Tan", "JT", 1, "weak"),
    (LEADER_ID, "Andrew", "AM", 0, "good"),
    ("5", "Mia Chen", "MC", 7, "fair"),
    ("6", "Liam O'Brien", "LO", 1, "good"),
    ("7", "Hana Sato", "HS", 1, "good"),
]
MINUTE = 60_000


def clock():
    return time.time_ns() // 1_000_000


class TripStore:
    def __init__(self, path, postgres_url=None):
        self.path = Path(path)
        self.url = postgres_url

    @contextmanager
    def transaction(self):
        if self.url:
            import psycopg
            from psycopg.rows import dict_row
            conn = psycopg.connect(self.url, row_factory=dict_row)
        else:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(self.path, timeout=10)
            conn.row_factory = sqlite3.Row
        try:
            # Serialize state transitions across requests, timers and Gunicorn workers.
            if self.url:
                conn.execute("SELECT pg_advisory_xact_lock(781354220)")
                conn.execute("SET LOCAL search_path TO hike_demo")
            else:
                conn.execute("BEGIN IMMEDIATE")

            def query(sql, params=()):
                return conn.execute(sql.replace("?", "%s") if self.url else sql, params)

            yield query
            conn.commit()
        finally:
            conn.close()  # Uncommitted work rolls back on error.

    def initialize(self, now):
        with self.transaction() as q:
            if self.url:
                q("CREATE SCHEMA IF NOT EXISTS hike_demo")
            q("""CREATE TABLE IF NOT EXISTS hike_heartbeat (
                id INTEGER PRIMARY KEY, interval_ms BIGINT NOT NULL, anchor BIGINT NOT NULL)""")
            q("INSERT INTO hike_heartbeat VALUES (1,?,0) ON CONFLICT(id) DO NOTHING", (5 * MINUTE,))
            q("""CREATE TABLE IF NOT EXISTS hike_members (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, initials TEXT NOT NULL,
                seen BIGINT NOT NULL, sample TEXT NOT NULL, evidence TEXT NOT NULL,
                lost BIGINT, incident TEXT, claimed_by TEXT)""")
            q("""CREATE TABLE IF NOT EXISTS hike_checkins (
                member_id TEXT NOT NULL, sample_id TEXT NOT NULL, payload TEXT NOT NULL,
                PRIMARY KEY(member_id, sample_id))""")
            q("""CREATE TABLE IF NOT EXISTS hike_alerts (
                incident TEXT NOT NULL, stage TEXT NOT NULL, member_id TEXT NOT NULL,
                issued BIGINT NOT NULL, message TEXT NOT NULL,
                PRIMARY KEY(incident, stage))""")
            q("""CREATE TABLE IF NOT EXISTS hike_sms_delivery (
                incident TEXT PRIMARY KEY, state TEXT NOT NULL)""")
            for member, name, initials, age, signal in ROSTER:
                seen = now - age * MINUTE
                sample = {"signal": signal, "battery": None, "location": None, "source": "fixture"}
                evidence = initial_evidence(member, seen)
                q("""INSERT INTO hike_members
                    (id,name,initials,seen,sample,evidence,lost) VALUES (?,?,?,?,?,?,?)
                    ON CONFLICT(id) DO NOTHING""",
                  (member, name, initials, seen, json.dumps(sample), json.dumps(evidence),
                   seen + 1 if member in ("1", "2") else None))
