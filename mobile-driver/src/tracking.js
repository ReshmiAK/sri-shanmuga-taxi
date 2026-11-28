// Driver location while the app is closed or the phone is locked. Android keeps this alive with a
// foreground service, which is why the driver sees a "you are online" notification while it runs.
// The task file is imported from index.js so it exists even when Android starts the app in the background.
import * as TaskManager from 'expo-task-manager';
import * as Location from 'expo-location';
import * as SecureStore from 'expo-secure-store';
import { API_URL } from './config';

const TASK = 'driver-location';

// Runs headless, with none of the app's state, so it reads the login token itself.
TaskManager.defineTask(TASK, async ({ data, error }) => {
  const last = data?.locations?.[data.locations.length - 1];
  if (error || !last) return;
  try {
    const token = await SecureStore.getItemAsync('token');
    if (!token) return;
    const { latitude, longitude, heading } = last.coords;
    const base = (await SecureStore.getItemAsync('serverUrl')) || API_URL;
    await fetch(`${base}/api/driver/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ lat: latitude, lng: longitude, ...(heading >= 0 ? { heading } : {}) }),
    });
  } catch {
    // No signal for a moment: the next update will get through.
  }
});

// Starts background tracking. With ask=true it shows the "Allow all the time" permission prompt.
// Returns false when background permission is missing, so the caller can warn the driver.
export async function startTracking({ title, body }, ask = false) {
  try {
    let perm = await Location.getBackgroundPermissionsAsync();
    if (perm.status !== 'granted' && ask) perm = await Location.requestBackgroundPermissionsAsync();
    if (perm.status !== 'granted') return false;
    if (await Location.hasStartedLocationUpdatesAsync(TASK)) return true;
    await Location.startLocationUpdatesAsync(TASK, {
      accuracy: Location.Accuracy.Balanced,
      timeInterval: 10000, // also while parked: the server treats a driver silent for 2 minutes as out of range
      distanceInterval: 0,
      pausesUpdatesAutomatically: false,
      foregroundService: { notificationTitle: title, notificationBody: body, notificationColor: '#F6C90E' },
    });
    return true;
  } catch {
    return false;
  }
}

export async function stopTracking() {
  try {
    if (await Location.hasStartedLocationUpdatesAsync(TASK)) await Location.stopLocationUpdatesAsync(TASK);
  } catch {}
}
