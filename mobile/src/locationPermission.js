import * as Location from 'expo-location';

// True if foreground location is already allowed. Never shows a dialog, so screens can call it on mount.
export async function hasLocationPermission() {
  try {
    return (await Location.getForegroundPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

// Asks for foreground location unless it is already granted. Resolves to true or false and never
// throws, so a refused prompt can never block the action that triggered it.
export async function ensureLocationPermission() {
  try {
    if (await hasLocationPermission()) return true;
    return (await Location.requestForegroundPermissionsAsync()).granted;
  } catch {
    return false;
  }
}
