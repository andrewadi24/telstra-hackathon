// Which suburb a point or route is in, from the bundled boundaries. The network availability check
// asks by suburb, state and postcode. No React or native code, and no network.
import { haversineMeters } from '../mapUtils.js';
import { areaTest, interpolate } from './lookup.js';

// A route is sampled this often, so it can only miss a suburb it clips for less than this.
const ROUTE_STEP_METERS = 50;

export const suburbKey = ({ name, state, postcode }) => `${name}|${state}|${postcode}`;

// `entries` is [{name, state, postcode, polygons}], polygons being MultiPolygon coordinates.
export function createSuburbs(entries) {
  const suburbs = entries.map((entry) => {
    const suburb = { ...entry, key: suburbKey(entry) };
    return { suburb, contains: areaTest(entry.polygons) };
  });
  let last = null; // Neighbouring points are usually in the same suburb, so try it first.

  // The box around every suburb, so a route far from the area costs next to nothing.
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [x, y] of entries.flatMap((entry) => entry.polygons.flatMap((rings) => rings[0]))) {
    west = Math.min(west, x);
    east = Math.max(east, x);
    south = Math.min(south, y);
    north = Math.max(north, y);
  }

  function at(point) {
    const { latitude, longitude } = point;
    if (longitude < west || longitude > east || latitude < south || latitude > north) return null;
    if (!last?.contains(point)) last = suburbs.find((item) => item.contains(point)) ?? null;
    return last?.suburb ?? null;
  }

  // The suburbs a route ([{latitude, longitude}]) passes through, in the order it first enters
  // them. `outside` is true when part of the route is in none of them.
  function alongRoute(route) {
    const found = new Map();
    let outside = false;
    const visit = (point) => {
      const suburb = at(point);
      if (suburb) found.set(suburb.key, suburb);
      else outside = true;
    };

    if (route?.length) visit(route[0]);
    for (let i = 0; i < (route?.length ?? 0) - 1; i += 1) {
      const a = route[i];
      const b = route[i + 1];
      const steps = Math.ceil(haversineMeters(a, b) / ROUTE_STEP_METERS);
      for (let step = 1; step <= steps; step += 1) visit(interpolate(a, b, step / steps));
    }
    return { suburbs: [...found.values()], outside };
  }

  return { at, alongRoute };
}
