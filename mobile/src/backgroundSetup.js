import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, PermissionsAndroid, Platform } from 'react-native';
import {
  heartbeatStatus, openBatterySettings, openLocationSettings, openNotificationSettings,
} from './heartbeatService';

const { PERMISSIONS, RESULTS } = PermissionsAndroid;
const has = permission => PermissionsAndroid.check(permission).catch(() => false);

// Shows Android's dialog. After "Don't allow" twice Android answers without a dialog, so the only way
// left is the app's page in the phone's settings.
async function requestOrSettings(permission) {
  const result = await PermissionsAndroid.request(permission);
  if (result === RESULTS.NEVER_ASK_AGAIN) await Linking.openSettings();
}

async function requestLocation() {
  // Android 12+ only offers "Precise" when both are asked for together.
  const result = await PermissionsAndroid.requestMultiple([
    PERMISSIONS.ACCESS_FINE_LOCATION, PERMISSIONS.ACCESS_COARSE_LOCATION,
  ]);
  if (result[PERMISSIONS.ACCESS_FINE_LOCATION] === RESULTS.NEVER_ASK_AGAIN) await Linking.openSettings();
}

// Everything the phone must allow for check-ins to keep going with the app closed. Reads only, no dialogs.
// null when this phone has no background check-ins (iOS, or a build without the native module).
async function readSetup() {
  const status = heartbeatStatus();
  if (!status) return null;
  const [location, background, phone, notifications] = await Promise.all([
    has(PERMISSIONS.ACCESS_FINE_LOCATION),
    Platform.Version >= 29 ? has(PERMISSIONS.ACCESS_BACKGROUND_LOCATION) : true,
    has(PERMISSIONS.READ_PHONE_STATE),
    Platform.Version >= 33 ? has(PERMISSIONS.POST_NOTIFICATIONS) : true,
  ]);
  return [
    {
      key: 'services', title: 'Turn on location', done: status.locationServices, action: 'Open settings',
      detail: 'Location is switched off for the whole phone.', run: openLocationSettings,
    },
    {
      key: 'location', title: 'Allow precise location', done: location, action: 'Allow',
      detail: 'Your group can see where you last checked in. Keep "Precise" selected.', run: requestLocation,
    },
    {
      key: 'background', title: 'Allow location all the time', done: location && background,
      disabled: !location, action: 'Open settings',
      detail: 'Choose "Allow all the time", so your position is still sent when the app is closed.',
      run: () => requestOrSettings(PERMISSIONS.ACCESS_BACKGROUND_LOCATION),
    },
    {
      key: 'battery', title: 'Remove battery limits', done: status.batteryUnrestricted, action: 'Allow',
      detail: 'Stops the phone from pausing check-ins to save battery.', run: openBatterySettings,
    },
    {
      key: 'notifications', title: 'Allow notifications', done: notifications && status.notifications, action: 'Allow',
      detail: 'Alerts you when someone in your group can\'t be reached, and shows that check-ins are running.',
      run: async () => {
        if (notifications) return openNotificationSettings();
        return requestOrSettings(PERMISSIONS.POST_NOTIFICATIONS);
      },
    },
    {
      key: 'phone', title: 'Allow phone signal access', done: phone, action: 'Allow',
      detail: 'Shares your signal strength. Calls and contacts are not read.',
      run: () => requestOrSettings(PERMISSIONS.READ_PHONE_STATE),
    },
  ];
}

// The list above, read again whenever the user comes back from the phone's settings.
export function useBackgroundSetup() {
  const [items, setItems] = useState(null);
  const refresh = useCallback(async () => {
    const latest = await readSetup().catch(() => null);
    setItems(latest);
    return latest;
  }, []);
  useEffect(() => {
    refresh();
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') refresh(); });
    return () => subscription.remove();
  }, [refresh]);
  return { items, missing: items ? items.filter(item => !item.done).length : 0, refresh };
}
