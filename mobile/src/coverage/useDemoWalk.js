// Moves a simulated hiker along the demo walk. It only drives what the map screen draws: it never
// changes the phone's location and nothing is sent to the server or the group.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { analyzeRouteCoverage, coverageAt } from './index';
import { DEMO_WALK } from './demoWalk';
import { pointAlong } from './lookup';

const TICK_MS = 500;
const WALK_DURATION_MS = 60_000; // The whole walk is replayed in a minute.

export function useDemoWalk() {
  const [meters, setMeters] = useState(null); // Distance walked, or null when not running.
  const { segments, totalMeters } = useMemo(() => analyzeRouteCoverage(DEMO_WALK), []);
  const moving = meters !== null && meters < totalMeters;

  useEffect(() => {
    if (!moving) return undefined;
    const step = (totalMeters * TICK_MS) / WALK_DURATION_MS;
    const timer = setInterval(() => {
      setMeters((walked) => (walked === null ? null : Math.min(totalMeters, walked + step)));
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [moving, totalMeters]);

  const hiker = useMemo(() => {
    if (meters === null) return null;
    const position = pointAlong(DEMO_WALK, meters);
    return { ...position, status: coverageAt(position) };
  }, [meters]);

  const start = useCallback(() => setMeters(0), []);
  const stop = useCallback(() => setMeters(null), []);

  return { hiker, meters, totalMeters, segments, finished: meters === totalMeters, start, stop };
}
