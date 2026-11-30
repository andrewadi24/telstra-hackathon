import { requireOptionalNativeModule } from 'expo';

/**
 * Background check-ins (Android). See HeartbeatService.kt.
 *
 *   sync(json): save { apiUrl, token, phone, groups } and start the service. False if Android refused.
 *   stop(): stop the service and forget everything it saved.
 *   checkInNow(groupId): ask the running service for a check-in. False if it is not running.
 *   getStatus(): { running, batteryUnrestricted, locationServices, notifications }
 *   openBatterySettings(), openLocationSettings(), openNotificationSettings()
 */
// Expo Go uses foreground JavaScript check-ins when the service is unavailable.
export default requireOptionalNativeModule('Heartbeat');
