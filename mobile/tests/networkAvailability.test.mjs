import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeRoute, summarizeSuburb } from '../src/coverage/availability.js';

const event = (over = {}) => ({
  startsAt: null, endsAt: null, planned: true, technology: '4G', area: null, ...over,
});
const report = (lists = {}) => ({ current: [], upcoming: [], scheduled: [], ...lists });
const suburb = { name: 'Darley', polygons: ['suburb outline'] };

test('ranks what is happening now above what is coming', () => {
  const level = (lists) => summarizeSuburb(report(lists), suburb).level;
  assert.equal(level({}), 'clear');
  assert.equal(level({ scheduled: [event()] }), 'later');
  assert.equal(level({ upcoming: [event()], scheduled: [event()] }), 'soon');
  assert.equal(level({ current: [event()], upcoming: [event()] }), 'maintenance');
  assert.equal(level({ current: [event(), event({ planned: false })] }), 'outage');
});

test('words planned and unplanned events differently', () => {
  const label = (lists) => summarizeSuburb(report(lists), suburb).label;
  assert.equal(label({ current: [event()] }), 'Planned maintenance now');
  assert.equal(label({ current: [event({ planned: false })] }), 'Outage now');
  assert.equal(label({ upcoming: [event()] }), 'Planned maintenance within 24 hours');
  assert.equal(label({ upcoming: [event({ planned: false })] }), 'Outage expected within 24 hours');
});

test('shows when a current event ends', () => {
  const endsAt = new Date(2026, 9, 2, 8, 5).getTime();
  assert.equal(summarizeSuburb(report({ current: [event({ endsAt })] }), suburb).detail, 'Until 2 Oct 08:05');
  assert.equal(summarizeSuburb(report({ current: [event()] }), suburb).detail, 'No end time given');
});

test('shades the reported area, or the suburb when none is given, only for 4G events now', () => {
  const areas = (lists) => summarizeSuburb(report(lists), suburb).areas;
  assert.deepEqual(areas({ current: [event({ area: 'footprint' })] }), ['footprint']);
  assert.deepEqual(areas({ current: [event()] }), [suburb.polygons]);
  assert.deepEqual(areas({ current: [event({ area: 'footprint' }), event()] }), ['footprint', suburb.polygons]);
  assert.deepEqual(areas({ upcoming: [event()] }), []);
  assert.deepEqual(areas({ current: [event({ technology: '5G' })] }), []);
});

test('lists 5G-only events without counting them against the suburb', () => {
  const summary = summarizeSuburb(report({ current: [event({ technology: ' 5g ' })] }), suburb);
  assert.equal(summary.level, 'minor');
  // Anything that is not clearly 5G only is treated as affecting the map.
  for (const technology of ['4G, 5G', null]) {
    assert.equal(summarizeSuburb(report({ current: [event({ technology })] }), suburb).level, 'maintenance');
  }
});

const ok = (name, level) => ({ suburb: { name }, status: 'ok', summary: { level, label: level } });
const route = (results, over = {}) => summarizeRoute({ results, total: results.length, outside: false, ...over });

test('calls a route clear only when every suburb on it was checked', () => {
  assert.deepEqual(route([ok('A', 'clear'), ok('B', 'later')]), {
    tone: 'plain', lines: ['No 4G outages now or within 24 hours (2 suburbs)'],
  });
  for (const incomplete of [
    route([ok('A', 'clear'), { suburb: { name: 'B' }, status: 'error' }]),
    route([ok('A', 'clear'), { suburb: { name: 'B' }, status: 'loading' }]),
    route([ok('A', 'clear')], { total: 20 }),
    route([ok('A', 'clear')], { outside: true }),
    route([]),
  ]) {
    assert.ok(incomplete.lines.length && !incomplete.lines.some((line) => line.startsWith('No 4G')));
  }
});

test('lists the worst affected suburbs first and counts the rest', () => {
  const summary = route([
    ok('A', 'soon'), ok('B', 'maintenance'), ok('C', 'clear'), ok('D', 'outage'), ok('E', 'soon'),
  ]);
  assert.deepEqual(summary, {
    tone: 'alert', lines: ['D: outage', 'B: maintenance', 'A: soon', '+1 more affected'],
  });
  assert.equal(route([ok('A', 'soon')]).tone, 'warn');
});

test('reports failed, unfinished and unchecked suburbs', () => {
  const failed = { suburb: { name: 'B' }, status: 'error' };
  assert.deepEqual(route([failed], { total: 3, outside: true }), {
    tone: 'warn',
    lines: [
      "Couldn't check 1 of 1 suburb",
      'Only the first 1 of 3 suburbs were checked',
      'Part of the route is outside the suburb data',
    ],
  });
  assert.deepEqual(route([ok('A', 'clear'), { suburb: { name: 'B' }, status: 'loading' }]), {
    tone: 'plain', lines: ['Checking network status (1 of 2)...'],
  });
});
