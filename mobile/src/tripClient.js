import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Battery from 'expo-battery';
import { API_URL } from './config';
import { clearSession, getToken, loadSession } from './session';
import { readTelephony } from './telephony';

// Everything saved on the phone for a trip is keyed by group and member (the logged-in phone number).
function queuePrefix({ groupId, memberId }) {
  return `trip:group:${groupId}:check-in:${memberId}:`;
}

function isMemberCheckIn(key, context) {
  return key.startsWith(queuePrefix(context));
}

export async function api(path, body, method = body ? 'POST' : 'GET') {
  await loadSession(); // Make sure the stored token has been read before the first request.
  const token = getToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${API_URL}/api${path}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const result = await response.json();
    if (!response.ok) {
      // A 401 on a request that carried our token means the session is over. Only clear it if it is
      // still the same token, so a late reply cannot log out a newer login. A wrong password on
      // /auth/login sends no token, so it never reaches this branch.
      if (response.status === 401 && token && getToken() === token) await clearSession();
      const error = new Error(result.error || `Server returned ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return result;
  } finally {
    clearTimeout(timeout);
  }
}

export async function queueCheckIn(location, observedAt, heartbeatAt, context, canSave) {
  // A restart or a clock correction can revisit a boundary. Keep the original sample.
  const marker = `trip:group:${context.groupId}:last-heartbeat:${context.memberId}`;
  if (heartbeatAt != null && Number(await AsyncStorage.getItem(marker)) >= heartbeatAt) return;
  const [network, battery, batteryState, lowPower] = await Promise.all([
    NetInfo.fetch().catch(() => null),
    Battery.getBatteryLevelAsync().catch(() => -1),
    Battery.getBatteryStateAsync().catch(() => Battery.BatteryState.UNKNOWN),
    Battery.isLowPowerModeEnabledAsync().catch(() => null),
  ]);
  const strength = network?.details?.strength;
  // The server accepts good, fair, weak, none or unavailable. With no strength reading the field is left
  // out and the radio reading (telephony) decides, else the server stores "unavailable".
  let signal;
  if (network?.isConnected === false) signal = 'none';
  else if (Number.isFinite(strength) && strength >= 0) {
    signal = strength < 30 ? 'weak' : strength < 65 ? 'fair' : 'good';
  }
  const id = heartbeatAt == null
    ? `${observedAt}-${Math.random().toString(36).slice(2)}`
    : `${heartbeatAt}-heartbeat`;
  // id, observedAt and heartbeatAt are bookkeeping for this phone's queue. The server does not read them.
  const sample = {
    id, observedAt, ...(heartbeatAt == null ? {} : { heartbeatAt }), signal, location,
    battery: battery >= 0 ? Math.round(battery * 100) : null,
    // Plugged in (charging or full) is true, on battery is false, anything else is null (not known).
    charging: batteryState === Battery.BatteryState.CHARGING || batteryState === Battery.BatteryState.FULL ? true
      : batteryState === Battery.BatteryState.UNPLUGGED ? false : null,
    lowPowerMode: typeof lowPower === 'boolean' ? lowPower : null,
    telephony: readTelephony(), // Raw radio values from the native module, null off Android.
  };
  if (canSave && !canSave()) return;
  const record = [queuePrefix(context) + id, JSON.stringify(sample)];
  if (heartbeatAt == null) await AsyncStorage.setItem(...record);
  else await AsyncStorage.multiSet([record, [marker, String(heartbeatAt)]]);
}

export async function discardGroupData(groups) {
  const prefixes = groups.map(group => `trip:group:${group.id}:`);
  const keys = (await AsyncStorage.getAllKeys()).filter(key => prefixes.some(prefix => key.startsWith(prefix)));
  if (keys.length) await AsyncStorage.multiRemove(keys);
}

// On logout: forget this account's queued check-ins, heartbeat markers, clock and cached group list.
export async function clearUserData(memberId) {
  const keys = (await AsyncStorage.getAllKeys()).filter(key =>
    key === `trip:joined-groups:${memberId}` ||
    (key.startsWith('trip:group:') && (key.includes(`:check-in:${memberId}:`) ||
      key.endsWith(`:last-heartbeat:${memberId}`) || key.endsWith(`:heartbeat-clock:${memberId}`) ||
      key.endsWith(`:started-check-in:${memberId}`)))
  );
  if (keys.length) await AsyncStorage.multiRemove(keys);
}

// Samples queued by older builds may carry signals the server no longer accepts.
function serverSignal(signal) {
  if (signal === 'no_signal') return 'none';
  return ['good', 'fair', 'weak', 'none', 'unavailable'].includes(signal) ? signal : undefined;
}

const flushing = new Map();
export async function oldestQueuedAt(context) {
  const keys = (await AsyncStorage.getAllKeys()).filter(key => isMemberCheckIn(key, context));
  const times = keys.map(key => Number(key.slice(key.lastIndexOf(':') + 1).split('-')[0]));
  return times.length ? Math.min(...times) : null;
}

export function flushCheckIns(context) {
  const key = queuePrefix(context);
  if (!flushing.has(key)) {
    flushing.set(key, sendPending(context).finally(() => { flushing.delete(key); }));
  }
  return flushing.get(key);
}

async function sendPending(context) {
  const keys = (await AsyncStorage.getAllKeys()).filter(key => isMemberCheckIn(key, context))
    .sort((a, b) => a.slice(a.lastIndexOf(':') + 1).localeCompare(b.slice(b.lastIndexOf(':') + 1)));
  for (const key of keys) {
    const value = await AsyncStorage.getItem(key);
    if (!value) continue;
    const { signal, location, battery, charging, lowPowerMode, telephony } = JSON.parse(value);
    const body = { signal: serverSignal(signal), location, battery, charging, lowPowerMode, telephony };
    // TEMP-CHECKIN-LOG: remove once the check-in body has been verified on a phone.
    if (__DEV__) console.log('CHECKIN', JSON.stringify(body));
    try {
      await api(`/groups/${context.groupId}/check-in`, body, 'POST');
    } catch (error) {
      // The server will never accept this sample (trip ended or not running, group deleted, removed
      // from the group), so drop it. Anything else (offline, 5xx, logged out) keeps it for a retry.
      if (![400, 403, 404, 409].includes(error.status)) throw error;
      if (__DEV__) console.warn('CHECKIN dropped:', error.status, error.message);
    }
    await AsyncStorage.removeItem(key);
  }
}
