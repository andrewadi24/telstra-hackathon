import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Battery from 'expo-battery';
import { API_URL } from './config';

// Each Expo session represents one member of the shared demonstration trip.
export const MEMBER_ID = process.env.EXPO_PUBLIC_MEMBER_ID || '4';
const QUEUE_PREFIX = `trip:check-in:${MEMBER_ID}:`;

function isMemberCheckIn(key) {
  return key.startsWith(QUEUE_PREFIX) ||
    (key.startsWith('trip:check-in:') && key.includes(`:${MEMBER_ID}:`));
}

export async function api(path, body, method = body ? 'POST' : 'GET') {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${API_URL}/api${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Server returned ${response.status}`);
    return result;
  } finally {
    clearTimeout(timeout);
  }
}

export async function queueCheckIn(location, observedAt, heartbeatAt) {
  // A restart or a clock correction can revisit a boundary. Keep the original sample.
  const marker = `trip:last-heartbeat:${MEMBER_ID}`;
  if (heartbeatAt != null && Number(await AsyncStorage.getItem(marker)) >= heartbeatAt) return;
  const [network, battery] = await Promise.all([
    NetInfo.fetch().catch(() => null),
    Battery.getBatteryLevelAsync().catch(() => -1),
  ]);
  const strength = network?.details?.strength;
  let signal = 'unknown';
  if (network?.isConnected === false) signal = 'no_signal';
  else if (Number.isFinite(strength) && strength >= 0) {
    signal = strength < 30 ? 'weak' : strength < 65 ? 'fair' : 'good';
  } else if (network?.isConnected) signal = 'connected';
  const id = heartbeatAt == null
    ? `${observedAt}-${Math.random().toString(36).slice(2)}`
    : `${heartbeatAt}-heartbeat`;
  const sample = {
    id, observedAt, heartbeatAt, signal, location,
    transport: network?.type ?? null,
    strengthPercent: Number.isFinite(strength) && strength >= 0 ? strength : null,
    battery: battery >= 0 ? Math.round(battery * 100) : null,
  };
  const record = [QUEUE_PREFIX + id, JSON.stringify(sample)];
  if (heartbeatAt == null) await AsyncStorage.setItem(...record);
  else await AsyncStorage.multiSet([record, [marker, String(heartbeatAt)]]);
}

let flushing;
export async function oldestQueuedAt() {
  const keys = (await AsyncStorage.getAllKeys()).filter(isMemberCheckIn);
  const times = keys.map(key => Number(key.slice(key.lastIndexOf(':') + 1).split('-')[0]));
  return times.length ? Math.min(...times) : null;
}

export function flushCheckIns() {
  if (!flushing) {
    flushing = sendPending().finally(() => { flushing = null; });
  }
  return flushing;
}

async function sendPending() {
  const keys = (await AsyncStorage.getAllKeys()).filter(isMemberCheckIn)
    .sort((a, b) => a.slice(a.lastIndexOf(':') + 1).localeCompare(b.slice(b.lastIndexOf(':') + 1)));
  for (const key of keys) {
    const value = await AsyncStorage.getItem(key);
    if (!value) continue;
    const sample = JSON.parse(value);
    const receipt = await api(`/members/${MEMBER_ID}/check-ins`, sample);
    if (!receipt.accepted || receipt.id !== sample.id) throw new Error('Missing check-in receipt');
    await AsyncStorage.removeItem(key);
  }
}
