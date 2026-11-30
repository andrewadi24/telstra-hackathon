import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveApiUrl } from '../src/apiUrl.js';
import { networkSignal } from '../src/networkSignal.js';
import { toMember } from '../src/members.js';

const emulator = 'google/sdk_gphone64_x86_64/emu64xa:17/test:user/release-keys';

test('Android Studio emulator uses the laptop host without adb reverse', () => {
  assert.equal(resolveApiUrl('http://127.0.0.1:5000', null, emulator), 'http://10.0.2.2:5000');
  assert.equal(resolveApiUrl(undefined, 'localhost:8081', emulator), 'http://10.0.2.2:5000');
  assert.equal(resolveApiUrl(undefined, '[::1]:8081', emulator), 'http://10.0.2.2:5000');
  assert.equal(resolveApiUrl(undefined, undefined, emulator), 'http://10.0.2.2:5000');
});

test('keeps USB device, LAN and hosted backend addresses', () => {
  const local = 'http://127.0.0.1:5000';
  assert.equal(resolveApiUrl(local, null, 'samsung/e3qxxx/e3q:16/test:user/release-keys'), local);
  assert.equal(resolveApiUrl(local, null), local);
  assert.equal(resolveApiUrl('https://example.com', 'localhost:8081', emulator), 'https://example.com');
  assert.equal(resolveApiUrl(undefined, '192.168.0.9:8081', emulator), 'http://192.168.0.9:5000');
  assert.equal(resolveApiUrl(undefined, '[fd00::1]:8081'), 'http://[fd00::1]:5000');
});

test('the foreground heartbeat includes Wi-Fi even when strength is unavailable', () => {
  const active = { type: 'wifi', isConnected: true };
  assert.deepEqual(networkSignal({ ...active, details: { strength: 82 } }), { wifi: { strength: 82 } });
  assert.deepEqual(networkSignal({ ...active, details: { strength: 0 } }), { wifi: { strength: 0 } });
  assert.deepEqual(networkSignal(active), { wifi: { strength: null } });
  assert.deepEqual(networkSignal({ ...active, details: { strength: -1 } }), { wifi: { strength: null } });
  assert.deepEqual(networkSignal({ ...active, isConnected: false }), { signal: 'none' });
  assert.deepEqual(networkSignal({ type: 'cellular', isConnected: true }), {});
});

test('member details describe Wi-Fi when it supplied the tier', () => {
  const member = { phone: '123', name: 'Sam', issues: ['weak_signal'], signal: 'weak',
    telemetry: { signalSource: 'wifi', telephony: { serviceState: 'out_of_service' } } };
  const displayed = toMember(member, {});
  assert.equal(displayed.badgeVariant, 'weak');
  assert.equal(displayed.reason, 'Wi-Fi signal is weak.');
  assert.equal(toMember({ ...member, signal: 'unavailable', issues: [] }, {}).reason,
    'Wi-Fi signal strength is unavailable.');
});
