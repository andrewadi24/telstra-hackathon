const EARTH_RADIUS_M = 6_371_000;
const WALKING_SPEED_MPS = 1.35;

export const DEFAULT_CENTER = {
  latitude: -37.8136,
  longitude: 144.9631,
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
