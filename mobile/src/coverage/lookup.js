// Point and route lookups over the modelled coverage layers. No React or native code, and no
// network, so it works offline. GeoJSON coordinates are [longitude, latitude].
import { haversineMeters } from '../mapUtils.js';

const COORDINATE_EPSILON = 1e-10;
const FRACTION_EPSILON = 1e-10;

const cross = (ax, ay, bx, by) => ax * by - ay * bx;

function prepareRing(ring) {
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
  const edges = [];
  for (let i = 1; i < ring.length; i += 1) {
    const [x1, y1] = ring[i - 1];
    const [x2, y2] = ring[i];
    const dx = x2 - x1;
    const dy = y2 - y1;
    edges.push({
      x1, y1, x2, y2, dx, dy, length: Math.hypot(dx, dy),
      minX: Math.min(x1, x2), maxX: Math.max(x1, x2),
      minY: Math.min(y1, y2), maxY: Math.max(y1, y2),
    });
  }
  const bounds = { minX, minY, maxX, maxY };
  const count = Math.min(64, Math.floor(edges.length / 16));
  if (count < 2 || minY === maxY) return { ...bounds, edges };

  // Index large rings by latitude. An edge belongs to every bucket it crosses.
  const buckets = Array.from({ length: count }, () => []);
  const bucketAt = (y) =>
    Math.max(0, Math.min(count - 1, Math.floor(((y - minY) * count) / (maxY - minY))));
  for (const edge of edges) {
    const last = bucketAt(edge.maxY);
    for (let bucket = bucketAt(edge.minY); bucket <= last; bucket += 1) {
      buckets[bucket].push(edge);
    }
  }
  return { ...bounds, edges, buckets, bucketAt };
}

function edgesBetween(ring, south, north) {
  if (!ring.buckets) return ring.edges;
  const first = ring.bucketAt(south);
  // A wider query uses the unsplit list so an edge is never processed twice.
  return first === ring.bucketAt(north) ? ring.buckets[first] : ring.edges;
}

const overlaps = (a, b) =>
  a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY;

// Even-odd ray casting: a point is inside if a line going east from it crosses the ring an odd
// number of times. The bounds test skips most rings without walking them.
function inRing(ring, x, y, includeBoundary) {
  const { minX, minY, maxX, maxY } = ring;
  if (x < minX || x > maxX || y < minY || y > maxY) return false;
  let inside = false;
  for (const edge of edgesBetween(ring, y, y)) {
    if (y < edge.minY || y > edge.maxY) continue;
    const { x1, y1, y2, dx, dy } = edge;
    if (
      x >= edge.minX && x <= edge.maxX &&
      Math.abs(cross(dx, dy, x - x1, y - y1)) <= COORDINATE_EPSILON * edge.length
    ) {
      return includeBoundary;
    }
    if (y1 > y !== y2 > y && x < x1 + ((y - y1) * dx) / dy) inside = !inside;
  }
  return inside;
}

const prepare = (multiPolygon) => multiPolygon.map((rings) => rings.map(prepareRing));

function inMultiPolygon(polygons, x, y) {
  // A hole's interior is covered. Its boundary still belongs to the gap polygon.
  return polygons.some(
    ([outer, ...holes]) => inRing(outer, x, y, true) && !holes.some((hole) => inRing(hole, x, y, false))
  );
}

// A test for whether a point is inside the coordinates of a GeoJSON MultiPolygon.
export function areaTest(multiPolygon) {
  const polygons = prepare(multiPolygon);
  return ({ latitude, longitude }) => inMultiPolygon(polygons, longitude, latitude);
}

function addCut(cuts, fraction) {
  if (fraction > FRACTION_EPSILON && fraction < 1 - FRACTION_EPSILON) cuts.push(fraction);
}

function addRingCuts(cuts, line, ring) {
  if (!overlaps(line, ring)) return;
  const { x, y, dx, dy, lengthSquared } = line;
  const lineLength = Math.sqrt(lengthSquared);
  for (const edge of edgesBetween(ring, line.minY, line.maxY)) {
    if (!overlaps(line, edge)) continue;
    const { x1, y1, x2, y2, dx: edgeX, dy: edgeY } = edge;
    const offsetX = x1 - x;
    const offsetY = y1 - y;
    const determinant = cross(dx, dy, edgeX, edgeY);
    const offsetCross = cross(offsetX, offsetY, dx, dy);

    if (Math.abs(determinant) > FRACTION_EPSILON * lineLength * edge.length) {
      const alongEdge = offsetCross / determinant;
      if (alongEdge >= -FRACTION_EPSILON && alongEdge <= 1 + FRACTION_EPSILON) {
        addCut(cuts, cross(offsetX, offsetY, edgeX, edgeY) / determinant);
      }
    } else if (Math.abs(offsetCross) <= COORDINATE_EPSILON * lineLength) {
      // Collinear edges can overlap the route. Cut at both projected endpoints.
      addCut(cuts, (offsetX * dx + offsetY * dy) / lengthSquared);
      addCut(cuts, ((x2 - x) * dx + (y2 - y) * dy) / lengthSquared);
    }
  }
}

export function interpolate(a, b, t) {
  return {
    latitude: a.latitude + (b.latitude - a.latitude) * t,
    longitude: a.longitude + (b.longitude - a.longitude) * t,
  };
}

// The position `meters` along a route, held at the start or end if it is outside the route.
export function pointAlong(route, meters) {
  let remaining = Math.max(0, meters);
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = route[i];
    const b = route[i + 1];
    const length = haversineMeters(a, b);
    if (length > 0 && remaining <= length) {
      return interpolate(a, b, remaining / length);
    }
    remaining -= length;
  }
  return route[route.length - 1];
}

/**
 * `bbox` is [minLon, minLat, maxLon, maxLat]. `gaps` is the built GeoJSON layer of dead zones.
 *
 * A status is 'gap' (no predicted 4G), 'covered' or 'unknown' (outside the data).
 */
export function createCoverage({ bbox, gaps }) {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const gapPolygons = prepare(gaps.features[0].geometry.coordinates);
  const outline = prepareRing([[minLon, minLat], [maxLon, minLat], [maxLon, maxLat], [minLon, maxLat], [minLon, minLat]]);
  const boundaries = [outline, ...gapPolygons.flat()];

  function at({ latitude, longitude }) {
    const inside =
      longitude >= minLon && longitude <= maxLon && latitude >= minLat && latitude <= maxLat;
    if (!inside) return 'unknown';
    // A spot with 5G but no 4G is part of the gaps layer, so it counts as a gap.
    return inMultiPolygon(gapPolygons, longitude, latitude) ? 'gap' : 'covered';
  }

  // Splits a route ([{latitude, longitude}]) into stretches with one status each.
  function alongRoute(route) {
    const segments = [];
    const meters = { gap: 0, covered: 0, unknown: 0 };
    let totalMeters = 0;
    let gapCount = 0;

    for (let i = 0; i < (route?.length ?? 0) - 1; i += 1) {
      const a = route[i];
      const b = route[i + 1];
      const length = haversineMeters(a, b);
      if (length === 0) continue;
      totalMeters += length;

      const x = a.longitude;
      const y = a.latitude;
      const dx = b.longitude - x;
      const dy = b.latitude - y;
      const line = {
        x, y, dx, dy, lengthSquared: dx * dx + dy * dy,
        minX: Math.min(x, b.longitude),
        minY: Math.min(y, b.latitude),
        maxX: Math.max(x, b.longitude),
        maxY: Math.max(y, b.latitude),
      };
      const touchesData = overlaps(line, outline);
      const cuts = [];
      if (touchesData) {
        for (const boundary of boundaries) addRingCuts(cuts, line, boundary);
        if (cuts.length > 1) cuts.sort((left, right) => left - right);
      }
      cuts.push(1);

      // Between two crossings, the midpoint represents the whole stretch.
      let from = 0;
      for (const to of cuts) {
        if (to - from <= FRACTION_EPSILON) continue;
        const status = touchesData ? at(interpolate(a, b, (from + to) / 2)) : 'unknown';
        const end = to === 1 ? { latitude: b.latitude, longitude: b.longitude } : interpolate(a, b, to);
        meters[status] += length * (to - from);

        const last = segments[segments.length - 1];
        if (last?.status === status) {
          last.coordinates.push(end);
        } else {
          if (status === 'gap') gapCount += 1;
          segments.push({ status, coordinates: [interpolate(a, b, from), end] });
        }
        from = to;
      }
    }

    return { segments, meters, totalMeters, gapCount };
  }

  return { at, alongRoute };
}
