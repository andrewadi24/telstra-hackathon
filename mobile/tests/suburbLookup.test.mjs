import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DEMO_WALK } from '../src/coverage/demoWalk.js';
import { createSuburbs } from '../src/coverage/suburbs.js';

const read = (name) => JSON.parse(readFileSync(new URL(`../src/coverage/data/${name}.json`, import.meta.url)));
const bundled = createSuburbs(read('suburbs').suburbs);
const point = (longitude, latitude = 1) => ({ longitude, latitude });
const square = (name, west, east) => ({
  name,
  state: 'VIC',
  postcode: '3000',
  polygons: [[[[west, 0], [east, 0], [east, 2], [west, 2], [west, 0]]]],
});
const label = (suburb) => suburb && `${suburb.name} ${suburb.state} ${suburb.postcode}`;

test('names the suburb, state and postcode of places in the bundled area', () => {
  for (const [spot, expected] of [
    [point(144.9648, -37.8136), 'Melbourne VIC 3000'],
    [point(144.973, -37.842), 'Melbourne VIC 3004'], // The same suburb's second postcode.
    [point(144.437, -37.675), 'Bacchus Marsh VIC 3340'],
    [point(144.4161, -37.6051), 'Lerderderg VIC 3458'],
  ]) {
    assert.equal(label(bundled.at(spot)), expected);
  }
});

test('has no suburb for the bay or for places outside the area', () => {
  assert.equal(bundled.at(point(144.85, -37.93)), null);
  assert.equal(bundled.at(point(151.2093, -33.8688)), null);
});

test('gives every suburb a key of its own and a postcode the API accepts', () => {
  const entries = read('suburbs').suburbs;
  const keys = new Set(entries.map((s) => `${s.name}|${s.state}|${s.postcode}`));
  assert.equal(keys.size, entries.length);
  assert.ok(entries.every((s) => /^\d{4}$/.test(s.postcode) && s.polygons.length));
});

test('lists the suburbs the demo walk crosses once each, in the order it enters them', () => {
  const { suburbs, outside } = bundled.alongRoute(DEMO_WALK);
  assert.deepEqual(suburbs.map((s) => s.name), ['Darley', 'Coimadai', 'Lerderderg', 'Myrniong']);
  assert.equal(outside, false);
});

test('finds a suburb crossed between two far-apart route points', () => {
  const lookup = createSuburbs([
    square('West', 1, 1.01), square('Middle', 1.01, 1.012), square('East', 1.012, 1.02),
  ]);
  const { suburbs, outside } = lookup.alongRoute([point(1.001), point(1.019)]);
  assert.deepEqual(suburbs.map((s) => s.name), ['West', 'Middle', 'East']);
  assert.equal(outside, false);
});

test('says when part of a route is in no known suburb', () => {
  const lookup = createSuburbs([square('Only', 1, 1.01)]);
  const route = lookup.alongRoute([point(1.005), point(1.02)]);
  assert.deepEqual(route.suburbs.map((s) => s.name), ['Only']);
  assert.equal(route.outside, true);
  assert.deepEqual(lookup.alongRoute([]), { suburbs: [], outside: false });
});
