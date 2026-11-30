import assert from 'node:assert/strict';
import test from 'node:test';
import { toMember } from '../src/members.js';

const lowBatteryMember = {
  phone: '123',
  name: 'Sam',
  lastCheckInAt: 1000,
  battery: 15,
  signal: 'good',
  status: 'warning',
  issues: ['low_battery'],
  telemetry: { signalSource: 'wifi' },
};

test('a reachable member with low battery shows a warning even with good signal', () => {
  const member = toMember(lowBatteryMember, { now: 1000 });
  assert.equal(member.badgeVariant, 'low_battery');
  assert.equal(member.summaryGroup, 'warn');
  assert.equal(member.lastSeenMinutes, 0);
  assert.match(member.reason, /Battery is 15%/);
});

test('a later healthy check-in clears the battery badge', () => {
  const member = toMember({ ...lowBatteryMember, battery: 16, status: 'ok', issues: [] }, { now: 1000 });
  assert.equal(member.badgeVariant, 'good');
  assert.equal(member.summaryGroup, 'ok');
});

test('unreachability takes priority and the details still show low battery', () => {
  const member = toMember({ ...lowBatteryMember, issues: ['missed_check_in', 'low_battery'] }, { now: 1000 });
  assert.equal(member.badgeVariant, 'no_signal');
  assert.equal(member.summaryGroup, 'danger');
  assert.match(member.reason, /Battery is 15%/);
});

test('weak or absent signal counts as a warning while check-ins are still arriving', () => {
  for (const [signal, badgeVariant] of [['weak', 'weak'], ['none', 'no_signal_warning']]) {
    const member = toMember({
      ...lowBatteryMember,
      battery: 80,
      signal,
      issues: ['weak_signal'],
      telemetry: { signalSource: 'telephony' },
    }, { now: 1000 });
    assert.equal(member.badgeVariant, badgeVariant);
    assert.equal(member.summaryGroup, 'warn');
    assert.equal(member.lastSeenMinutes, 0);
  }
});

test('old signal readings do not count as warnings once the trip ends', () => {
  for (const signal of ['weak', 'none']) {
    const member = toMember({ ...lowBatteryMember, signal, status: null, issues: [] }, { now: 1000 });
    assert.equal(member.summaryGroup, 'ok');
  }
});

test('a network loss takes priority over weak signal and the details show both', () => {
  const member = toMember({
    ...lowBatteryMember,
    signal: 'weak',
    issues: ['lost_connection', 'weak_signal'],
  }, { now: 1000 });
  assert.equal(member.badgeVariant, 'no_signal');
  assert.equal(member.summaryGroup, 'danger');
  assert.match(member.reason, /lost its connection/);
  assert.match(member.reason, /Wi-Fi signal is weak/);
});
