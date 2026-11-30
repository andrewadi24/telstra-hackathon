import { Platform } from 'react-native';
import { API_URL } from './config';
import { getToken } from './session';

// Thin wrapper around the native background heartbeat (modules/heartbeat, Android only). Everything here
// is safe to call anywhere: off Android, or in a build without the module, it does nothing.
function native() {
  if (Platform.OS !== 'android') return null;
  try {
    return require('../modules/heartbeat').default;
  } catch {
    return null;
  }
}

function attempt(action, fallback) {
  const module = native();
  if (!module) return fallback;
  try {
    return action(module);
  } catch (error) {
    if (__DEV__) console.warn('Heartbeat:', error.message);
    return fallback;
  }
}

export const heartbeatSupported = () => native() !== null;

// Hands the service the login and the groups, and starts it. Call it while the app is on screen. With no
// trip waiting or running it stops the service instead.
export function syncHeartbeat(phone, groups) {
  const token = getToken();
  const open = groups.filter(group => group.state !== 'ended')
    .map(({ id, state, checkInMinutes }) => ({ id, state, checkInMinutes }));
  if (!token || !open.length) return stopHeartbeat();
  return attempt(module => module.sync(JSON.stringify({ apiUrl: API_URL, token, phone, groups: open })), false);
}

export const stopHeartbeat = () => attempt(module => { module.stop(); return true; }, false);

// null when there is no native module.
export const heartbeatStatus = () => attempt(module => module.getStatus(), null);

// While true, the service is the only sender and the JS clock must not check in as well.
export const heartbeatRunning = () => Boolean(heartbeatStatus()?.running);

export const checkInNow = groupId => attempt(module => module.checkInNow(groupId), false);

export const openBatterySettings = () => attempt(module => module.openBatterySettings(), false);
export const openLocationSettings = () => attempt(module => module.openLocationSettings(), false);
export const openNotificationSettings = () => attempt(module => module.openNotificationSettings(), false);
