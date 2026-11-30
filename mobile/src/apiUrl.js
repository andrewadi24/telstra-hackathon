export function resolveApiUrl(configuredUrl, hostUri, emulatorFingerprint) {
  const host = hostUri?.startsWith('[')
    ? hostUri.slice(0, hostUri.indexOf(']') + 1)
    : hostUri?.split(':')[0];
  const url = configuredUrl || (host ? `http://${host}:5000` : 'http://localhost:5000');

  // On the Android Studio emulator, 10.0.2.2 reaches the laptop even after adb reverse is lost.
  const stockEmulator = emulatorFingerprint?.startsWith('google/sdk_gphone') ||
    emulatorFingerprint?.startsWith('generic');
  return stockEmulator
    ? url.replace(/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i, 'http://10.0.2.2')
    : url;
}
