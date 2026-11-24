"""SQLite storage for groups, members, check-ins, alerts and user accounts."""
import json
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from .telstra_mock import demo_phone, initial_evidence

# Everyone is identified by their phone number in +E.164 form.
LEADER_PHONE = demo_phone(4)
DEMO_GROUP_ID = "0" * 32
ROSTER = [
    (demo_phone(1), "Andrew Adisaputra", "AA", 18, "good"),
    (demo_phone(2), "Justin Hadinata", "JH", 22, "fair"),
    (demo_phone(3), "Kevin Jonathan", "KJ", 1, "weak"),
    (LEADER_PHONE, "Andrew Swasti", "AS", 0, "good"),
    (demo_phone(5), "Marcell Sugianto", "MS", 7, "fair"),
    (demo_phone(6), "Hugh Mann", "HM", 1, "good"),
    (demo_phone(7), "Pierre Sonne", "PS", 1, "good"),
]
MINUTE = 60_000
TRIP_TABLES = ("sms_delivery", "alerts", "checkins", "members", "heartbeat")
TRIP_TABLE_PATTERN = re.compile(r"\bhike_(" + "|".join(TRIP_TABLES) + r")\b")


class GroupNotFound(Exception):
    pass


def clock():
    return time.time_ns() // 1_000_000


def initials(name):
    """Up to two letters for an avatar: "Sam Lee" → "SL". Skips emoji and punctuation."""
    letters = [word[0] for word in name.split() if word[0].isalnum()]
    return "".join(letters[:2]).upper() or "?"


def add_missing_columns(q, table, columns):
    """Bring a table created by an older version up to date."""
    existing = {row["name"] for row in q(f"PRAGMA table_info({table})").fetchall()}
    for name, kind in columns.items():
        if name not in existing:
            q(f"ALTER TABLE {table} ADD COLUMN {name} {kind}")


def new_join_code(q):
    code = secrets.token_hex(4).upper()
    while q("SELECT id FROM hike_groups WHERE join_code=?", (code,)).fetchone():
        code = secrets.token_hex(4).upper()
    return code


class TripStore:
    def __init__(self, path):
        self.path = Path(path)

    @contextmanager
    def transaction(self, group_id=None):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            # Serialize state transitions across requests, the alert timer and Gunicorn threads.
            conn.execute("BEGIN IMMEDIATE")

            def query(sql, params=()):
                return conn.execute(sql, params)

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

    def remove_member(self, q, group_id, phone):
        """Take one person out of a group, with their check-ins and alerts."""
        scoped = self.group_query(q, group_id)
        scoped("DELETE FROM hike_sms_delivery WHERE incident IN (SELECT incident FROM hike_alerts WHERE member_id=?)",
               (phone,))
        scoped("DELETE FROM hike_alerts WHERE member_id=?", (phone,))
        scoped("DELETE FROM hike_checkins WHERE member_id=?", (phone,))
        scoped("DELETE FROM hike_members WHERE id=?", (phone,))
        scoped("UPDATE hike_members SET claimed_by=NULL WHERE claimed_by=?", (phone,))
        q("DELETE FROM hike_group_memberships WHERE group_id=? AND member_id=?", (group_id, phone))

    def rename_member(self, q, phone, name):
        """Show a person's new profile name in every group they belong to."""
        groups = q("SELECT group_id FROM hike_group_memberships WHERE member_id=?", (phone,)).fetchall()
        for row in groups:
            self.group_query(q, row["group_id"])(
                "UPDATE hike_members SET name=?, initials=? WHERE id=?", (name, initials(name), phone))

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
               seen + 1 if member in (demo_phone(1), demo_phone(2)) else None))

    def initialize(self, now):
        with self.transaction() as q:
            q("""CREATE TABLE IF NOT EXISTS hike_users (
                phone TEXT PRIMARY KEY, password_hash TEXT NOT NULL, created_at BIGINT NOT NULL,
                name TEXT NOT NULL DEFAULT '', emergency_name TEXT, emergency_phone TEXT)""")
            add_missing_columns(q, "hike_users", {
                "name": "TEXT NOT NULL DEFAULT ''", "emergency_name": "TEXT", "emergency_phone": "TEXT"})
            # One row per device. "session" ties the device to a login, so logging out forgets it.
            q("""CREATE TABLE IF NOT EXISTS hike_push_tokens (
                token TEXT PRIMARY KEY, phone TEXT NOT NULL, session TEXT NOT NULL)""")
            q("""CREATE TABLE IF NOT EXISTS hike_push_sent (
                incident TEXT NOT NULL, stage TEXT NOT NULL, PRIMARY KEY(incident, stage))""")
            q("""CREATE TABLE IF NOT EXISTS hike_sessions (
                token_hash TEXT PRIMARY KEY, phone TEXT NOT NULL,
                created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL)""")
            q("""CREATE TABLE IF NOT EXISTS hike_groups (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, join_code TEXT NOT NULL UNIQUE,
                leader_id TEXT NOT NULL, started_at BIGINT, ended_at BIGINT)""")
            add_missing_columns(q, "hike_groups", {"ended_at": "BIGINT"})
            q("""CREATE TABLE IF NOT EXISTS hike_group_memberships (
                group_id TEXT NOT NULL, member_id TEXT NOT NULL,
                PRIMARY KEY(group_id, member_id))""")
            q("""CREATE TABLE IF NOT EXISTS hike_deleted_groups (
                id TEXT PRIMARY KEY, leader_id TEXT NOT NULL)""")
            self.initialize_demo(q, now)

    def initialize_demo(self, q, now):
        if q("SELECT id FROM hike_groups WHERE id=? AND leader_id='4'", (DEMO_GROUP_ID,)).fetchone():
            # Older databases used IDs "1"–"7" for the demo hikers. Reseed them with phone numbers.
            scoped = self.group_query(q, DEMO_GROUP_ID)
            for table in TRIP_TABLES:
                scoped(f"DROP TABLE IF EXISTS hike_{table}")
            q("DELETE FROM hike_group_memberships WHERE group_id=?", (DEMO_GROUP_ID,))
            q("DELETE FROM hike_groups WHERE id=?", (DEMO_GROUP_ID,))
        if (q("SELECT id FROM hike_groups WHERE id=?", (DEMO_GROUP_ID,)).fetchone()
                or q("SELECT id FROM hike_deleted_groups WHERE id=?", (DEMO_GROUP_ID,)).fetchone()):
            return

        # Adopt the original demo tables, including any history from an existing database.
        self.initialize_trip(q, now, seed=True)
        for table in TRIP_TABLES:
            q(f"ALTER TABLE hike_{table} RENAME TO g_{DEMO_GROUP_ID}_{table}")
        q("INSERT INTO hike_groups (id,name,join_code,leader_id,started_at) VALUES (?,?,?,?,?)",
          (DEMO_GROUP_ID, "Group Name", new_join_code(q), LEADER_PHONE, 0))
        scoped = self.group_query(q, DEMO_GROUP_ID)
        scoped("INSERT INTO hike_group_memberships (group_id,member_id) SELECT ?,id FROM hike_members",
               (DEMO_GROUP_ID,))
