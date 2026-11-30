import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createCoverage } from '../src/coverage/lookup.js';
import { haversineMeters } from '../src/mapUtils.js';

const point = (longitude, latitude = 1) => ({ longitude, latitude });
const rectangle = (west, south, east, north) =>
  [[west, south], [east, south], [east, north], [west, north], [west, south]];
const statusOf = ({ segments }) => segments.map(({ status }) => status);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6);

function coverageFor(polygons) {
  return createCoverage({
    bbox: [0, 0, 10, 10],
    gaps: { features: [{ geometry: { type: 'MultiPolygon', coordinates: polygons } }] },
  });
}

test('detects the documented short gap near Lerderderg Gorge', () => {
  const read = (name) => JSON.parse(readFileSync(new URL(`../src/coverage/data/${name}.json`, import.meta.url)));
  const coverage = createCoverage({ bbox: read('area').bbox, gaps: read('gaps') });
  const start = point(144.40898, -37.60510);
  const end = point(144.40946, -37.60510);

  assert.equal(coverage.at(start), 'covered');
  assert.equal(coverage.at(end), 'gap');
  const route = coverage.alongRoute([start, { ...end, label: 'Pinned destination' }]);
  assert.deepEqual(statusOf(route), ['covered', 'gap']);
  assert.equal(route.gapCount, 1);
  assert.ok(route.meters.gap > 12 && route.meters.gap < 13);
  near(route.meters.gap + route.meters.covered, route.totalMeters);
  assert.deepEqual(route.segments[0].coordinates.at(-1), route.segments[1].coordinates[0]);
  assert.deepEqual(route.segments[1].coordinates.at(-1), end);
});

test('finds a narrow gap between covered endpoints in either direction', () => {
  const coverage = coverageFor([[rectangle(1.0001, 0.5, 1.0002, 1.5)]]);
  const start = point(1);
  const end = point(1.0004);
  const expected = haversineMeters(start, end) / 4;

  for (const waypoints of [[start, end], [end, start]]) {
    const route = coverage.alongRoute(waypoints);
    assert.deepEqual(statusOf(route), ['covered', 'gap', 'covered']);
    assert.equal(route.gapCount, 1);
    near(route.meters.gap, expected);
  }
});

test('splits the route at the data boundary, around a hole and across consecutive route legs', () => {
  const coverage = coverageFor([[rectangle(2, 0.5, 8, 1.5), rectangle(4, 0.75, 6, 1.25)]]);
  const start = point(-1);
  const end = point(11);
  const route = coverage.alongRoute([start, point(3), point(3), end]);

  assert.deepEqual(statusOf(route), ['unknown', 'covered', 'gap', 'covered', 'gap', 'covered', 'unknown']);
  assert.equal(route.gapCount, 2);
  assert.equal(coverage.at(point(4)), 'gap');
  assert.equal(coverage.at(point(5)), 'covered');
  near(route.meters.gap + route.meters.covered + route.meters.unknown, route.totalMeters);
});

test('classifies an overlapping boundary consistently and ignores a zero-length touch', () => {
  const coverage = coverageFor([[rectangle(2, 2, 4, 4)]]);
  const alongEdge = coverage.alongRoute([point(1, 2), point(5, 2)]);
  const touchesCorner = coverage.alongRoute([point(1, 3), point(3, 1)]);

  assert.deepEqual(statusOf(alongEdge), ['covered', 'gap', 'covered']);
  assert.deepEqual(statusOf(touchesCorner), ['covered']);
  assert.equal(touchesCorner.meters.gap, 0);
});

test('finds an indexed boundary at a bucket edge and across buckets', () => {
  const ring = [];
  for (let i = 0; i < 16; i += 1) ring.push([2 + i / 4, 2]);
  for (let i = 0; i < 16; i += 1) ring.push([6, 2 + i / 4]);
  for (let i = 0; i < 16; i += 1) ring.push([6 - i / 4, 6]);
  for (let i = 0; i < 16; i += 1) ring.push([2, 6 - i / 4]);
  ring.push(ring[0]);
  const coverage = coverageFor([[ring]]);
  const cases = [
    [point(1, 4), point(7, 4)],
    [point(1, 1), point(7, 7)],
  ];

  assert.equal(coverage.at(point(2, 4)), 'gap');
  for (const pins of cases) {
    for (const waypoints of [pins, pins.toReversed()]) {
      const route = coverage.alongRoute(waypoints);
      assert.deepEqual(statusOf(route), ['covered', 'gap', 'covered']);
      assert.equal(route.gapCount, 1);
      near(route.meters.gap, route.totalMeters * 2 / 3);
    }
  }
});

test('keeps a route outside the dataset entirely unknown', () => {
  const coverage = coverageFor([[rectangle(2, 2, 4, 4)]]);
  const route = coverage.alongRoute([point(-1, 3), point(-1, 6), point(-2, 8)]);
  assert.deepEqual(statusOf(route), ['unknown']);
  assert.equal(route.gapCount, 0);
  near(route.meters.unknown, route.totalMeters);
});

test('a route with coincident vertices has no coverage stretches', () => {
  const coverage = coverageFor([]);
  const outside = point(12);
  assert.equal(coverage.at(outside), 'unknown');
  assert.deepEqual(coverage.alongRoute([outside, outside]), {
    segments: [],
    meters: { gap: 0, covered: 0, unknown: 0 },
    totalMeters: 0,
    gapCount: 0,
  });
});
