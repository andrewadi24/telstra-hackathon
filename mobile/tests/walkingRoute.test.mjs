import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchWalkingRoute, haversineMeters } from '../src/mapUtils.js';

const start = { latitude: -37.8183, longitude: 144.9671 };
const destination = { latitude: -37.8198, longitude: 144.9751 };
const walk = {
  geometry: {
    type: 'LineString',
    coordinates: [
      [start.longitude, start.latitude],
      [144.972, -37.8187],
      [destination.longitude, destination.latitude],
    ],
  },
  distance: 989.5,
  duration: 795.7,
};

test('uses the dedicated pedestrian backend and returns its route and ETA', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ code: 'Ok', routes: [walk] }),
  }));

  assert.deepEqual(await fetchWalkingRoute([start, destination]), {
    coordinates: [start, { longitude: 144.972, latitude: -37.8187 }, destination],
    distanceMeters: 989.5,
    durationSeconds: 795.7,
    isFallback: false,
  });
  assert.equal(fetchMock.mock.callCount(), 1);
  const [url] = fetchMock.mock.calls[0].arguments;
  assert.equal(
    url,
    'https://routing.openstreetmap.de/routed-foot/route/v1/foot/' +
      '144.967100,-37.818300;144.975100,-37.819800?overview=full&geometries=geojson'
  );
});

for (const [reason, fetchResponse] of [
  ['network failure', async () => { throw new Error('Offline'); }],
  ['service rejection', async () => ({ ok: false, status: 503 })],
  ['no walking route', async () => ({ ok: true, json: async () => ({ code: 'NoRoute' }) })],
  ['missing duration', async () => ({
    ok: true,
    json: async () => ({ code: 'Ok', routes: [{ ...walk, duration: null }] }),
  })],
]) {
  test(`keeps an untimed straight-line preview after ${reason}`, async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', fetchResponse);
    assert.deepEqual(await fetchWalkingRoute([start, destination]), {
      coordinates: [start, destination],
      distanceMeters: haversineMeters(start, destination),
      durationSeconds: null,
      isFallback: true,
    });
    assert.equal(fetchMock.mock.callCount(), 1);
  });
}
