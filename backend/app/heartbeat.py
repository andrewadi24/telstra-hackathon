"""The shared clock for the current demo trip. All times are Unix milliseconds."""
from dataclasses import dataclass

from .trip_store import MINUTE


@dataclass(frozen=True)
class Heartbeat:
    interval: int
    anchor: int
    grace = 30_000

    @classmethod
    def read(cls, q):
        row = q("SELECT interval_ms, anchor FROM hike_heartbeat WHERE id=1").fetchone()
        return cls(row["interval_ms"], row["anchor"])

    def slot(self, now):
        return self.anchor + (now - self.anchor) // self.interval * self.interval

    def missed(self, seen, now):
        return max(0, (self.slot(now - self.grace) - self.slot(seen)) // self.interval)

    def describe(self, now):
        slot = self.slot(now)
        return {"intervalMs": self.interval, "anchorAt": self.anchor, "graceMs": self.grace,
                "serverNow": now, "slotAt": slot, "nextAt": slot + self.interval}
