import Constants from 'expo-constants';

// An explicit URL takes precedence for deployed backends and non-LAN setups.
// Expo's hostUri points to the machine serving the app during development.
const hostUri = Constants.expoConfig?.hostUri;
const host = hostUri?.startsWith('[')
  ? hostUri.slice(0, hostUri.indexOf(']') + 1)
  : hostUri?.split(':')[0];

export const API_URL = process.env.EXPO_PUBLIC_API_URL ||
  (host ? `http://${host}:5000` : 'http://localhost:5000');
