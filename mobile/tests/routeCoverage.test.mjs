import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeRouteSignal } from '../src/mapUtils.js';

const start = { latitude: -37.81, longitude: 144.96 };
const end = { latitude: -37.81, longitude: 144.98 };
const route = [start, end];

function deadzone(longitude) {
  return { id: 'ridge', level: 'no_signal', latitude: start.latitude, longitude, radiusMeters: 120 };
}

test('detects a mapped deadzone at the middle of a straight route', () => {
  const analysis = analyzeRouteSignal(route, [deadzone(144.97)]);
  assert.equal(analysis.status, 'deadzone');
  assert.deepEqual(analysis.deadzoneHits.map(zone => zone.id), ['ridge']);
});

test('detects a mapped deadzone crossed before the midpoint of a straight route', () => {
  const analysis = analyzeRouteSignal(route, [deadzone(144.965)]);
  assert.equal(analysis.status, 'deadzone');
  assert.deepEqual(analysis.deadzoneHits.map(zone => zone.id), ['ridge']);
});

test('counts only the stretch of the route inside a short deadzone', () => {
  // The segment is about 1.76 km long and passes through the 240 m diameter.
  const analysis = analyzeRouteSignal(route, [deadzone(144.97)]);
  assert.ok(analysis.breakdown.no_signal > 0.1 && analysis.breakdown.no_signal < 0.2,
    `Expected about 14% without signal, got ${analysis.breakdown.no_signal * 100}%`);
  assert.deepEqual(analysis.segments.map(segment => segment.level), ['unknown', 'no_signal', 'unknown']);
  for (let i = 1; i < analysis.segments.length; i += 1) {
    assert.deepEqual(analysis.segments[i - 1].coordinates.at(-1), analysis.segments[i].coordinates[0]);
  }
});

test('reports no good-signal distance when no coverage data exists along the route', () => {
  const analysis = analyzeRouteSignal(route, [deadzone(145.02)]);
  assert.equal(analysis.status, 'unknown');
  assert.equal(analysis.breakdown.unknown, 1);
  assert.equal(analysis.breakdown.good, 0);
});

test('uses the worse signal where coverage circles overlap', () => {
  const ridge = deadzone(144.97);
  const good = { ...ridge, id: 'tower', level: 'good', radiusMeters: 2_000 };
  const analysis = analyzeRouteSignal(route, [good, ridge]);
  assert.deepEqual(analysis.segments.map(segment => segment.level), ['good', 'no_signal', 'good']);
  assert.ok(Math.abs(analysis.breakdown.good + analysis.breakdown.no_signal - 1) < 1e-9);
});
