import { requireOptionalNativeModule } from 'expo';

/**
 * Functions:
 *   getSnapshot(): { serviceState, rsrp, rsrq, technology, apiLevel, serviceStateAt, signalAt }
 *
 * A one-off read of the phone's radio. There is no event stream: the app reads a snapshot each time
 * it builds a check-in. serviceStateAt / signalAt are epoch milliseconds and both are the time of the
 * read.
 *
 * serviceState is in_service, out_of_service, emergency_only, power_off, unavailable (the radio could
 * not be read) or permission_denied (READ_PHONE_STATE not granted).
 *
 * With serviceState power_off or out_of_service, rsrp / rsrq / technology are always null: the OS
 * keeps the last reading after the radio is gone, so the module hides it. emergency_only keeps
 * its signal values.
 */
export default requireOptionalNativeModule('Telephony');
