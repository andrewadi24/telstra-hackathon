import { isRunningInExpoGo } from 'expo';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { api } from './tripClient';

// Expo delivers these server alerts to native Android builds via FCM.
function load() {
  if (Platform.OS !== 'android' || isRunningInExpoGo()) return null;
  try {
    return require('expo-notifications');
  } catch {
    return null;
  }
}
const Notifications = load();

// With the app on screen, Android shows nothing unless the app says so.
Notifications?.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false,
  }),
});

// The IDs must match ALERT_CHANNELS in backend/app/alerts.py. Once a phone has a channel the app cannot
// raise its importance, so changing that needs a new ID. The user can change it in the phone's settings.
function createChannels() {
  return Promise.all([
    Notifications.setNotificationChannelAsync('check-in-reminders', {
      name: 'Check-in reminders', importance: Notifications.AndroidImportance.HIGH, enableVibrate: true,
    }),
    Notifications.setNotificationChannelAsync('group-alerts', {
      name: 'Group alerts', importance: Notifications.AndroidImportance.MAX, enableVibrate: true,
    }),
  ]);
}

// Tells the server where to push for the logged-in user. Getting a token does not need the notification
// permission, so alerts start showing as soon as it is allowed.
async function register() {
  try {
    await createChannels(); // They must exist before a token is asked for.
    const { data: token } = await Notifications.getExpoPushTokenAsync(); // Needs extra.eas.projectId.
    await api('/me/push-token', { token });
  } catch (error) {
    if (__DEV__) console.warn('Push registration:', error.message);
  }
}

// Registers when the logged-in app starts and on each return to it. That retries a failed attempt and
// restores a token the server has forgotten. Logging out needs no call here: /auth/logout forgets it.
export function usePushRegistration() {
  useEffect(() => {
    if (!Notifications) return;
    register();
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') register(); });
    return () => subscription.remove();
  }, []);
}

// Asks to show notifications unless already allowed. Resolves to true or false and never throws, so a
// refusal can never block joining or creating a group.
export async function ensureNotificationPermission() {
  if (!Notifications) return false;
  try {
    await createChannels(); // Android 13+ may show its dialog only once a channel exists.
    return (await Notifications.requestPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

const useLastResponse = Notifications ? Notifications.useLastNotificationResponse : () => null;

// Calls onTap({ groupId, phone, type }) once for a tapped alert, whether the tap opened the app (even
// before logging in) or came while it was running. onTap must be stable (useCallback).
export function useAlertTap(onTap) {
  const response = useLastResponse();
  useEffect(() => {
    if (!response) return;
    Notifications.clearLastNotificationResponse(); // Handled: a later login must not replay it.
    const { data } = response.notification.request.content;
    if (typeof data?.groupId === 'string') onTap(data);
  }, [response, onTap]);
}

// Takes the group alerts off the screen. They name members, so they should not outlive the login. Other
// notifications, such as "Check-ins have stopped", stay.
export async function dismissGroupAlerts() {
  if (!Notifications) return;
  try {
    const shown = await Notifications.getPresentedNotificationsAsync();
    const tripAlerts = shown.filter(item => {
      const data = item.request.content.data;
      return data?.groupId || data?.type === 'emergency_contact';
    });
    await Promise.all(tripAlerts.map(item => Notifications.dismissNotificationAsync(item.request.identifier)));
  } catch {
    // Nothing to do: the user can still swipe them away.
  }
}
