// EXPO_PUBLIC_* values are read from .env at build time (see .env.example).
import * as SecureStore from 'expo-secure-store';

const BUILT_IN_URL = (process.env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:4000').replace(/\/$/, '');
export let API_URL = BUILT_IN_URL;

// Only the test build (eas.json "preview") lets the tester type another server address; a store build never does.
export const CAN_CHANGE_SERVER = process.env.EXPO_PUBLIC_ALLOW_SERVER_CHANGE === 'true';
export async function loadServerUrl() {
  if (!CAN_CHANGE_SERVER) return;
  try {
    const saved = await SecureStore.getItemAsync('serverUrl');
    if (saved) API_URL = saved;
  } catch {}
}
export async function saveServerUrl(url) {
  API_URL = url;
  await SecureStore.setItemAsync('serverUrl', url);
}
export const OFFICE_PHONE = process.env.EXPO_PUBLIC_OFFICE_PHONE || 'REPLACE-WITH-OFFICE-PHONE';

// The office map opens here (Dharmapuri town centre).
export const SERVICE_CENTER = { latitude: 12.1277, longitude: 78.1579 };
