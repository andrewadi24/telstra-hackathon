import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { resolveApiUrl } from './apiUrl';

// An explicit URL takes precedence for deployed backends and non-LAN setups.
// Expo's hostUri points to the machine serving the app during development.
export const API_URL = resolveApiUrl(
  process.env.EXPO_PUBLIC_API_URL,
  Constants.expoConfig?.hostUri,
  __DEV__ && Platform.OS === 'android' ? Platform.constants.Fingerprint : undefined
);
