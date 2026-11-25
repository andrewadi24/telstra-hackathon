import { PermissionsAndroid, Platform } from "react-native";

const PERMISSION = PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE;

// Asks for READ_PHONE_STATE unless it is already granted. Resolves to true or false, never throws,
// so a denied prompt can never block joining or creating a group. After "Don't ask again" Android
// answers instantly without showing a dialog, so calling this again is harmless.
export async function ensureTelephonyPermission() {
  if (Platform.OS !== "android") return false;
  try {
    if (await PermissionsAndroid.check(PERMISSION)) return true;
    const result = await PermissionsAndroid.request(PERMISSION, {
      title: "Phone signal access",
      message:
        "Your group can tell a coverage gap from real trouble only if this phone shares its signal strength and network state. Calls and contacts are not read.",
      buttonPositive: "Allow",
      buttonNegative: "Not now",
    });
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

// One telephony snapshot, or null off Android or on any error. The native module is loaded lazily
// so iOS and Expo Go builds do not crash on import.
export function readTelephony() {
  if (Platform.OS !== "android") return null;
  try {
    return require("../modules/telephony").default.getSnapshot();
  } catch {
    return null;
  }
}
