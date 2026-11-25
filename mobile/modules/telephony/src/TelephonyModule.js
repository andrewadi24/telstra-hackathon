import { requireNativeModule } from 'expo';

/**
 * Functions: getSnapshot(): { serviceState, rsrp, rsrq, technology, apiLevel }
 */
export default requireNativeModule('Telephony');
