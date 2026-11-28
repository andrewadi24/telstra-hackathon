// Point and route lookups over the modelled coverage layers. No React or native code, and no
// network, so it works offline. GeoJSON coordinates are [longitude, latitude].
import { haversineMeters } from '../mapUtils.js';

// Routes are checked at least this often, so a narrow gap is not stepped over.
const ROUTE_SAMPLE_METERS = 50;

function withBounds(ring) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { ring, minX, minY, maxX, maxY };
}

// Even-odd ray casting: a point is inside if a line going east from it crosses the ring an odd
// number of times. The bounds test skips most rings without walking them.
function inRing({ ring, minX, minY, maxX, maxY }, x, y) {
  if (x < minX || x > maxX || y < minY || y > maxY) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[j];
    if (y1 > y !== y2 > y && x < x1 + ((y - y1) * (x2 - x1)) / (y2 - y1)) inside = !inside;
  }
  return inside;
}

function prepare(featureCollection) {
  return featureCollection.features[0].geometry.coordinates.map((rings) => rings.map(withBounds));
}

function inMultiPolygon(polygons, x, y) {
  return polygons.some(
    ([outer, ...holes]) => inRing(outer, x, y) && !holes.some((hole) => inRing(hole, x, y))
  );
}

// The position `meters` along a route, held at the start or end if it is outside the route.
export function pointAlong(route, meters) {
  let remaining = Math.max(0, meters);
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = route[i];
    const b = route[i + 1];
    const length = haversineMeters(a, b);
    if (length > 0 && remaining <= length) {
      const t = remaining / length;
      return {
        latitude: a.latitude + (b.latitude - a.latitude) * t,
        longitude: a.longitude + (b.longitude - a.longitude) * t,
      };
    }
    remaining -= length;
  }
  return route[route.length - 1];
}

/**
 * `bbox` is [minLon, minLat, maxLon, maxLat]. `gaps` and `fiveG` are the built GeoJSON layers.
 *
 * A status is 'gap' (no predicted 4G), '4g', '5g' (4G and 5G) or 'unknown' (outside the data).
 */
export function createCoverage({ bbox, gaps, fiveG }) {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const gapPolygons = prepare(gaps);
  const fiveGPolygons = prepare(fiveG);

  function at({ latitude, longitude }) {
    const inside =
      longitude >= minLon && longitude <= maxLon && latitude >= minLat && latitude <= maxLat;
    if (!inside) return 'unknown';
    // Gaps first: a spot with 5G but no 4G counts as a gap.
    if (inMultiPolygon(gapPolygons, longitude, latitude)) return 'gap';
    return inMultiPolygon(fiveGPolygons, longitude, latitude) ? '5g' : '4g';
  }

  // Splits a route ([{latitude, longitude}]) into stretches with one status each.
  function alongRoute(route) {
    const segments = [];
    const meters = { gap: 0, '4g': 0, '5g': 0, unknown: 0 };
    let totalMeters = 0;
    let gapCount = 0;

    for (let i = 0; i < (route?.length ?? 0) - 1; i += 1) {
      const a = route[i];
      const b = route[i + 1];
      const length = haversineMeters(a, b);
      const steps = Math.max(1, Math.ceil(length / ROUTE_SAMPLE_METERS));
      const between = (t) => ({
        latitude: a.latitude + (b.latitude - a.latitude) * t,
        longitude: a.longitude + (b.longitude - a.longitude) * t,
      });

      for (let step = 0; step < steps; step += 1) {
        const status = at(between((step + 0.5) / steps));
        const end = between((step + 1) / steps);
        meters[status] += length / steps;
        totalMeters += length / steps;

        const last = segments[segments.length - 1];
        if (last?.status === status) {
          last.coordinates.push(end);
        } else {
          if (status === 'gap') gapCount += 1;
          segments.push({ status, coordinates: [between(step / steps), end] });
        }
      }
    }

    return { segments, meters, totalMeters, gapCount };
  }

  return { at, alongRoute };
}
