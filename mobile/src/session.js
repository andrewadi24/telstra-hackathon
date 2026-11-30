import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

// The token is a credential, so it lives in the Android Keystore via SecureStore.
// The profile and expiry are not secret and may be larger than SecureStore likes,
// so they stay in AsyncStorage.
const TOKEN_KEY = 'session.token';
const PROFILE_KEY = 'trip:session';

let current = null; // { token, expiresAt, profile } once loaded or after login.
let loading = null;
const listeners = new Set();

function notify() {
  listeners.forEach(listener => listener(current));
}

// Called by App.js. The listener gets the session, or null once it ends (logout or a 401).
export function subscribeSession(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSession() {
  return current;
}

export function getToken() {
  return current?.token ?? null;
}

// Reads the stored session once at startup. Resolves to the session, or null if there is none
// or it has expired.
export function loadSession() {
  if (!loading) {
    loading = (async () => {
      try {
        const [token, raw] = await Promise.all([
          SecureStore.getItemAsync(TOKEN_KEY),
          AsyncStorage.getItem(PROFILE_KEY),
        ]);
        const saved = raw ? JSON.parse(raw) : null;
        if (token && saved?.profile && saved.expiresAt > Date.now()) {
          current = { token, expiresAt: saved.expiresAt, profile: saved.profile };
        } else {
          current = null;
          if (token || raw) await wipeStorage();
        }
      } catch {
        current = null;
      }
      return current;
    })();
  }
  return loading;
}

// Takes the body of /auth/login or /auth/register.
export async function saveSession({ token, expiresAt, ...profile }) {
  await Promise.all([
    SecureStore.setItemAsync(TOKEN_KEY, token),
    AsyncStorage.setItem(PROFILE_KEY, JSON.stringify({ expiresAt, profile })),
  ]);
  current = { token, expiresAt, profile };
  loading = Promise.resolve(current);
  notify();
}

// For PATCH /me, so the cached profile follows the server.
export async function updateProfile(profile) {
  if (!current) return;
  current = { ...current, profile: { ...current.profile, ...profile } };
  await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify({ expiresAt: current.expiresAt, profile: current.profile }));
  notify();
}

async function wipeStorage() {
  await Promise.all([
    SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {}),
    AsyncStorage.removeItem(PROFILE_KEY).catch(() => {}),
  ]);
}

// Forgets the session on this device. Memory goes first, so requests stop sending the token at once.
export async function clearSession() {
  current = null;
  loading = Promise.resolve(null);
  notify();
  await wipeStorage();
}
