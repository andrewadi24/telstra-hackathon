const EARTH_RADIUS_M = 6_371_000;
const WALKING_SPEED_MPS = 1.35;

export const DEFAULT_CENTER = {
  latitude: -37.8136,
  longitude: 144.9631,
};

export const SIGNAL_META = {
  unknown: {
    label: 'Unknown coverage',
    shortLabel: 'Unknown',
    color: '#929A96',
    rank: -1,
  },
  good: {
    label: 'Good signal',
    shortLabel: 'Good',
    color: '#75DB9B',
    fill: 'rgba(117, 219, 155, 0.16)',
    stroke: 'rgba(117, 219, 155, 0.55)',
    rank: 0,
  },
  fair: {
    label: 'Fair signal',
    shortLabel: 'Fair',
    color: '#92D5AC',
    fill: 'rgba(146, 213, 172, 0.14)',
    stroke: 'rgba(146, 213, 172, 0.5)',
    rank: 1,
  },
  weak: {
    label: 'Weak signal',
    shortLabel: 'Weak',
    color: '#FFBA3B',
    fill: 'rgba(255, 186, 59, 0.22)',
    stroke: 'rgba(255, 186, 59, 0.78)',
    rank: 2,
  },
  no_signal: {
    label: 'Deadzone (no signal)',
    shortLabel: 'Deadzone',
    color: '#FF5252',
    fill: 'rgba(158, 11, 34, 0.30)',
    stroke: 'rgba(255, 82, 82, 0.85)',
    rank: 3,
  },
};

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineMeters(a, b) {
  if (!a || !b) return 0;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function formatDistance(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '--';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(meters < 10_000 ? 1 : 0)} km`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '--';
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours} hr ${minutes} min` : `${hours} hr`;
}

export function formatCoordLabel(coord) {
  if (!coord) return '';
  return `${coord.latitude.toFixed(4)}, ${coord.longitude.toFixed(4)}`;
}

export function extractMemberCoordinates(member) {
  const loc = member?.telemetry?.location;
  if (loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)) {
    return { latitude: loc.latitude, longitude: loc.longitude };
  }
  if (Number.isFinite(member?.lat) && Number.isFinite(member?.lng)) {
    return { latitude: member.lat, longitude: member.lng };
  }
  return null;
}

export function normalizeSignalLevel(member) {
  const raw = member?.telemetry?.signal ?? member?.badgeVariant;
  if (raw === 'no_signal' || raw === 'off_route') return 'no_signal';
  if (raw === 'weak') return 'weak';
  if (raw === 'fair') return 'fair';
  if (raw === 'good' || raw === 'connected') return 'good';
  return 'fair';
}

/**
 * Combines real member check-in locations with simulated coverage zones
 * anchored near the active map center so deadzone avoidance can be demonstrated
 * even before field telemetry populates every cell.
 */
export function buildNetworkZones(anchorCenter = DEFAULT_CENTER, members = [], userLocation = null, userSignal = null) {
  const center = anchorCenter || DEFAULT_CENTER;
  const zones = [
    {
      id: 'demo-deadzone-north',
      name: 'Ridge Shadow (Demo Deadzone)',
      level: 'no_signal',
      latitude: center.latitude + 0.0062,
      longitude: center.longitude + 0.0045,
      radiusMeters: 340,
      isDemo: true,
    },
    {
      id: 'demo-deadzone-west',
      name: 'Gully Pocket (Demo Deadzone)',
      level: 'no_signal',
      latitude: center.latitude - 0.0048,
      longitude: center.longitude - 0.0068,
      radiusMeters: 280,
      isDemo: true,
    },
    {
      id: 'demo-weak-ne',
      name: 'Canopy Corridor (Demo Weak)',
      level: 'weak',
      latitude: center.latitude + 0.0031,
      longitude: center.longitude + 0.0018,
      radiusMeters: 420,
      isDemo: true,
    },
    {
      id: 'demo-weak-south',
      name: 'Valley Dip (Demo Weak)',
      level: 'weak',
      latitude: center.latitude - 0.0056,
      longitude: center.longitude + 0.0029,
      radiusMeters: 360,
      isDemo: true,
    },
    {
      id: 'demo-good-hub',
      name: 'Trailhead Tower (Demo Good)',
      level: 'good',
      latitude: center.latitude,
      longitude: center.longitude,
      radiusMeters: 450,
      isDemo: true,
    },
  ];

  for (const member of members) {
    const coord = extractMemberCoordinates(member);
    if (!coord) continue;
    const level = normalizeSignalLevel(member);
    zones.push({
      id: `member-signal-${member.id}`,
      name: `${member.name} check-in`,
      level,
      latitude: coord.latitude,
      longitude: coord.longitude,
      radiusMeters: 160,
      isDemo: false,
    });
  }

  if (userLocation && userSignal) {
    zones.push({
      id: 'self-live-signal',
      name: 'Your device reading',
      level: userSignal,
      latitude: userLocation.latitude,
      longitude: userLocation.longitude,
      radiusMeters: 140,
      isDemo: false,
    });
  }

  return zones;
}

function wrapLongitude(degrees) {
  return ((degrees + 540) % 360) - 180;
}

function zoneCrossing(a, b, zone) {
  // Project onto a local plane in metres, centred on this coverage circle.
  const metresPerRadianEast = EARTH_RADIUS_M * Math.cos(toRad(zone.latitude));
  const ax = metresPerRadianEast * toRad(wrapLongitude(a.longitude - zone.longitude));
  const ay = EARTH_RADIUS_M * toRad(a.latitude - zone.latitude);
  const dx = metresPerRadianEast * toRad(wrapLongitude(b.longitude - a.longitude));
  const dy = EARTH_RADIUS_M * toRad(b.latitude - a.latitude);
  const length = Math.hypot(dx, dy);
  if (!length) return null;
  const along = -(ax * dx + ay * dy) / length;
  const across = (ax * dy - ay * dx) / length;
  const halfChordSquared = zone.radiusMeters ** 2 - across ** 2;
  if (halfChordSquared <= 0) return null;
  const halfChord = Math.sqrt(halfChordSquared);
  const from = Math.max(0, (along - halfChord) / length);
  const to = Math.min(1, (along + halfChord) / length);
  return from < to ? { zone, from, to } : null;
}

function pointAlong(a, b, fraction) {
  if (fraction === 0) return a;
  if (fraction === 1) return b;
  return {
    latitude: a.latitude + (b.latitude - a.latitude) * fraction,
    longitude: wrapLongitude(a.longitude + wrapLongitude(b.longitude - a.longitude) * fraction),
  };
}

/**
 * Classifies each segment of a route against known network coverage zones
 * so the map can highlight deadzone and weak-signal stretches.
 */
export function analyzeRouteSignal(routeCoords, zones) {
  if (!Array.isArray(routeCoords) || routeCoords.length < 2) {
    return {
      status: 'unknown',
      deadzoneHits: [],
      weakHits: [],
      segments: [],
      breakdown: { good: 0, fair: 0, weak: 0, no_signal: 0, unknown: 0 },
    };
  }

  const deadzoneMap = new Map();
  const weakMap = new Map();
  const segments = [];
  const totals = { good: 0, fair: 0, weak: 0, no_signal: 0, unknown: 0 };
  let totalMeters = 0;

  for (let i = 0; i < routeCoords.length - 1; i += 1) {
    const a = routeCoords[i];
    const b = routeCoords[i + 1];
    const stepMeters = haversineMeters(a, b);
    if (!stepMeters) continue;
    totalMeters += stepMeters;
    const crossings = zones.map(zone => zoneCrossing(a, b, zone)).filter(Boolean);
    const cuts = [...new Set([0, 1, ...crossings.flatMap(({ from, to }) => [from, to])])]
      .sort((left, right) => left - right);
    crossings.sort((left, right) => SIGNAL_META[right.zone.level].rank - SIGNAL_META[left.zone.level].rank);

    for (const { zone } of crossings) {
      if (zone.level === 'no_signal') deadzoneMap.set(zone.id, zone);
      if (zone.level === 'weak') weakMap.set(zone.id, zone);
    }

    for (let j = 1; j < cuts.length; j += 1) {
      const from = cuts[j - 1];
      const to = cuts[j];
      const middle = (from + to) / 2;
      const level = crossings.find(crossing => crossing.from < middle && middle < crossing.to)
        ?.zone.level ?? 'unknown';
      totals[level] += (to - from) * stepMeters;
      const end = pointAlong(a, b, to);
      const prev = segments[segments.length - 1];
      if (prev?.level === level) {
        prev.coordinates.push(end);
      } else {
        segments.push({ level, coordinates: [pointAlong(a, b, from), end] });
      }
    }
  }

  const deadzoneHits = Array.from(deadzoneMap.values());
  const weakHits = Array.from(weakMap.values());
  let status = 'clear';
  if (deadzoneHits.length) status = 'deadzone';
  else if (weakHits.length) status = 'weak';
  else if (totals.unknown || !totalMeters) status = 'unknown';
  const breakdown = Object.fromEntries(
    Object.entries(totals).map(([level, meters]) => [level, meters / (totalMeters || 1)])
  );

  return { status, deadzoneHits, weakHits, segments, breakdown };
}

function pointToSegmentMeters(p, a, b) {
  const cosLat = Math.cos(toRad(a.latitude));
  const ax = 0;
  const ay = 0;
  const bx = (b.longitude - a.longitude) * 111_320 * cosLat;
  const by = (b.latitude - a.latitude) * 110_540;
  const px = (p.longitude - a.longitude) * 111_320 * cosLat;
  const py = (p.latitude - a.latitude) * 110_540;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px, py);
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
  return Math.hypot(px - t * dx, py - t * dy);
}

/**
 * Computes an intermediate waypoint outside any deadzone circle intersecting
 * the direct path between start and destination.
 */
export function computeDeadzoneDetour(start, destination, zones) {
  if (!start || !destination) return null;
  const deadzones = zones.filter((z) => z.level === 'no_signal');
  const blocking = deadzones.find(
    (z) => pointToSegmentMeters(z, start, destination) < z.radiusMeters + 80
  );
  if (!blocking) return null;

  const cosLat = Math.cos(toRad(blocking.latitude));
  const dx = (destination.longitude - start.longitude) * 111_320 * cosLat;
  const dy = (destination.latitude - start.latitude) * 110_540;
  const len = Math.hypot(dx, dy) || 1;
  // Perpendicular unit vector in meters.
  const nx = -dy / len;
  const ny = dx / len;
  const offsetMeters = blocking.radiusMeters + 160;

  const candidateA = {
    latitude: blocking.latitude + (ny * offsetMeters) / 110_540,
    longitude: blocking.longitude + (nx * offsetMeters) / (111_320 * cosLat),
  };
  const candidateB = {
    latitude: blocking.latitude - (ny * offsetMeters) / 110_540,
    longitude: blocking.longitude - (nx * offsetMeters) / (111_320 * cosLat),
  };

  const distA = haversineMeters(start, candidateA) + haversineMeters(candidateA, destination);
  const distB = haversineMeters(start, candidateB) + haversineMeters(candidateB, destination);
  return distA <= distB ? candidateA : candidateB;
}

export async function searchPlaces(query, nearCenter = DEFAULT_CENTER) {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const viewbox = [
      nearCenter.longitude - 0.25,
      nearCenter.latitude + 0.25,
      nearCenter.longitude + 0.25,
      nearCenter.latitude - 0.25,
    ].join(',');
    const url =
      `https://nominatim.openstreetmap.org/search?format=json&limit=5&addressdetails=1` +
      `&viewbox=${encodeURIComponent(viewbox)}&q=${encodeURIComponent(trimmed)}`;

    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'TelstraHackathonTrailMap/1.0',
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Search failed (${response.status})`);
    const items = await response.json();
    return items.map((item) => ({
      id: String(item.place_id),
      label: item.display_name.split(',').slice(0, 2).join(', '),
      detail: item.display_name.split(',').slice(2, 4).join(', ').trim(),
      latitude: Number(item.lat),
      longitude: Number(item.lon),
    }));
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchWalkingRoute(waypoints) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) {
    return null;
  }

  const coordsParam = waypoints
    .map((p) => `${p.longitude.toFixed(6)},${p.latitude.toFixed(6)}`)
    .join(';');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const url = `https://router.project-osrm.org/route/v1/foot/${coordsParam}?overview=full&geometries=geojson`;
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Routing returned ${response.status}`);
    const data = await response.json();
    const route = data?.routes?.[0];
    if (!route?.geometry?.coordinates?.length) {
      throw new Error('No route found');
    }
    return {
      coordinates: route.geometry.coordinates.map(([longitude, latitude]) => ({
        latitude,
        longitude,
      })),
      distanceMeters: route.distance,
      durationSeconds: route.duration,
      isFallback: false,
    };
  } catch {
    let distanceMeters = 0;
    for (let i = 0; i < waypoints.length - 1; i += 1) {
      distanceMeters += haversineMeters(waypoints[i], waypoints[i + 1]);
    }
    return {
      coordinates: waypoints,
      distanceMeters,
      durationSeconds: distanceMeters / WALKING_SPEED_MPS,
      isFallback: true,
    };
  } finally {
    clearTimeout(timeout);
  }
}
