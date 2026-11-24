"""Storage for the local demo or a configured Supabase Postgres database."""
import json
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from .telstra_mock import initial_evidence

LEADER_ID = "4"
DEMO_GROUP_ID = "0" * 32
ROSTER = [
    ("1", "Andrew Adisaputra", "AA", 18, "good"),
    ("2", "Justin Hadinata", "PN", 22, "fair"),
    ("3", "Kevin Jonathan", "KJ", 1, "weak"),
    (LEADER_ID, "Andrew Swasti", "AS", 0, "good"),
    ("5", "Marcell Sugianto", "MC", 7, "fair"),
    ("6", "Hugh Mann", "HM", 1, "good"),
    ("7", "Pierre Sonne", "PS", 1, "good"),
]
DEMO_MEMBER_IDS = {member[0] for member in ROSTER}
MINUTE = 60_000
TRIP_TABLES = ("sms_delivery", "alerts", "checkins", "members", "heartbeat")
TRIP_TABLE_PATTERN = re.compile(r"\bhike_(" + "|".join(TRIP_TABLES) + r")\b")


class GroupNotFound(Exception):
    pass


def clock():
    return time.time_ns() // 1_000_000


def new_join_code(q):
    code = secrets.token_hex(4).upper()
    while q("SELECT id FROM hike_groups WHERE join_code=?", (code,)).fetchone():
        code = secrets.token_hex(4).upper()
    return code


class TripStore:
    def __init__(self, path, postgres_url=None):
        self.path = Path(path)
        self.url = postgres_url

    @contextmanager
    def transaction(self, group_id=None):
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

            if group_id:
                if not query("SELECT id FROM hike_groups WHERE id=?", (group_id,)).fetchone():
                    raise GroupNotFound
                query = self.group_query(query, group_id)
            yield query
            conn.commit()
        finally:
            conn.close()  # Uncommitted work rolls back on error.

    @staticmethod
    def group_query(query, group_id):
        if not re.fullmatch(r"[0-9a-f]{32}", group_id):
            raise ValueError("Invalid group ID")
        def scoped(sql, params=()):
            sql = TRIP_TABLE_PATTERN.sub(lambda match: f"g_{group_id}_{match[1]}", sql)
            return query(sql, params)

        return scoped

    def delete_group(self, q, group_id, leader_id):
        scoped = self.group_query(q, group_id)
        for table in TRIP_TABLES:
            scoped(f"DROP TABLE IF EXISTS hike_{table}")
        q("DELETE FROM hike_group_memberships WHERE group_id=?", (group_id,))
        q("DELETE FROM hike_groups WHERE id=?", (group_id,))
        q("INSERT INTO hike_deleted_groups (id, leader_id) VALUES (?,?)", (group_id, leader_id))

    def initialize_trip(self, q, now, seed=False):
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
        if not seed:
            return
        for member, name, initials, age, signal in ROSTER:
            seen = now - age * MINUTE
            sample = {"signal": signal, "battery": None, "location": None, "source": "fixture"}
            evidence = initial_evidence(member, seen)
            q("""INSERT INTO hike_members
                (id,name,initials,seen,sample,evidence,lost) VALUES (?,?,?,?,?,?,?)
                ON CONFLICT(id) DO NOTHING""",
              (member, name, initials, seen, json.dumps(sample), json.dumps(evidence),
               seen + 1 if member in ("1", "2") else None))

    def initialize(self, now):
        with self.transaction() as q:
            if self.url:
                q("CREATE SCHEMA IF NOT EXISTS hike_demo")
            q("""CREATE TABLE IF NOT EXISTS hike_groups (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, join_code TEXT NOT NULL UNIQUE,
                leader_id TEXT NOT NULL, started_at BIGINT)""")
            q("""CREATE TABLE IF NOT EXISTS hike_group_memberships (
                group_id TEXT NOT NULL, member_id TEXT NOT NULL,
                PRIMARY KEY(group_id, member_id))""")
            q("""CREATE TABLE IF NOT EXISTS hike_deleted_groups (
                id TEXT PRIMARY KEY, leader_id TEXT NOT NULL)""")
            self.initialize_demo(q, now)

    def initialize_demo(self, q, now):
        if (q("SELECT id FROM hike_groups WHERE id=?", (DEMO_GROUP_ID,)).fetchone()
                or q("SELECT id FROM hike_deleted_groups WHERE id=?", (DEMO_GROUP_ID,)).fetchone()):
            return

        # Adopt the original demo tables, including any history from an existing database.
        self.initialize_trip(q, now, seed=True)
        for table in TRIP_TABLES:
            q(f"ALTER TABLE hike_{table} RENAME TO g_{DEMO_GROUP_ID}_{table}")
        q("INSERT INTO hike_groups (id,name,join_code,leader_id,started_at) VALUES (?,?,?,?,?)",
          (DEMO_GROUP_ID, "Group Name", new_join_code(q), LEADER_ID, 0))
        scoped = self.group_query(q, DEMO_GROUP_ID)
        scoped("INSERT INTO hike_group_memberships (group_id,member_id) SELECT ?,id FROM hike_members",
               (DEMO_GROUP_ID,))
