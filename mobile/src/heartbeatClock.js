// Use the trip's absolute boundaries so opening the app never shifts the next beat.
export const defaultClock = { anchorAt: 0, intervalMs: 300_000, graceMs: 30_000, offset: 0 };

export function startHeartbeatClock(onBeat, active) {
  let clock = defaultClock;
  let timer;
  let nextAt;
  let stopped = false;
  const serverNow = () => Date.now() + clock.offset;
  const slotAt = now => now - ((now - clock.anchorAt) % clock.intervalMs);

  function arm() {
    clearTimeout(timer);
    if (stopped || !active()) return;
    timer = setTimeout(() => {
      const now = serverNow();
      if (!active() || stopped) return;
      if (now >= nextAt) {
        // A suspended JS timer cannot recreate a snapshot from the past.
        const slot = slotAt(now);
        nextAt = slot + clock.intervalMs;
        if (now - slot <= clock.graceMs) onBeat(slot, now);
      }
      arm();
    }, Math.max(0, nextAt - serverNow()));
  }

  function sync(updated) {
    const changed = clock.intervalMs !== updated.intervalMs || clock.anchorAt !== updated.anchorAt ||
      Math.abs(clock.offset - updated.offset) > clock.graceMs;
    clock = updated;
    if (changed || nextAt == null) nextAt = slotAt(serverNow()) + clock.intervalMs;
    arm();
  }

  return {
    sync,
    resume() {
      if (nextAt != null) { nextAt = slotAt(serverNow()) + clock.intervalMs; arm(); }
    },
    stop() { stopped = true; clearTimeout(timer); },
  };
}
