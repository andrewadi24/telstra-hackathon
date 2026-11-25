import { requireNativeModule } from 'expo';

/**
 * Functions:
 *   getSnapshot(): { serviceState, rsrp, rsrq, technology, apiLevel, serviceStateAt, signalAt }
 *
 * serviceStateAt / signalAt are epoch milliseconds: when the OS last reported that field.
 * The two arrive separately, so signalAt can lag serviceStateAt (or the reverse). Compare them
 * to judge how stale a value is.
 *
 * With serviceState power_off or out_of_service, rsrp / rsrq / technology are always null: the OS
 * keeps the last reading after the radio is gone, so the module hides it. emergency_only keeps
 * its signal values.
 *
 * Events (Android 12 / API 31+ only; below that nothing is emitted):
 *   onSignalChange: same shape as getSnapshot(). Fires once on subscribe, then only when
 *   serviceState, rsrp, rsrq or technology differ from the last event sent.
 *   Subscribe with Telephony.addListener('onSignalChange', cb); call .remove() on the
 *   subscription to stop. The native side only registers with the OS while a listener exists.
 *   If READ_PHONE_STATE is not granted, one event with serviceState 'permission_denied' is sent
 *   and nothing is registered; grant the permission, remove the listener and add it again.
 */
export default requireNativeModule('Telephony');
