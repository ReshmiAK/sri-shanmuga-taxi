// Push notifications (Firebase Cloud Messaging, Android). They let a ride offer ring the driver's phone
// while the app is closed or the screen is locked. Everything here is best effort: with no Firebase
// setup (or in Expo Go) the app simply keeps using its live connection.
import { Platform } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { api } from './api';

// Expo Go no longer supports remote push, and merely loading expo-notifications there throws, so it is
// loaded only in real builds. In Expo Go the app uses its live connection only.
const inExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
const Notifications = inExpoGo ? null : require('expo-notifications');

// While the app is open, offers already appear on screen through the live connection, so skip the banner.
Notifications?.setNotificationHandler({
  handleNotification: async (n) => {
    const quiet = n.request.content.data?.type === 'offer';
    return { shouldShowBanner: !quiet, shouldShowList: !quiet, shouldPlaySound: !quiet, shouldSetBadge: false };
  },
});

let currentToken = null;

async function setUpChannels() {
  // Android reads the sound and importance from the channel, so these must exist before a push arrives.
  await Notifications.setNotificationChannelAsync('offers', {
    name: 'Ride offers',
    importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [0, 600, 300, 600, 300, 600],
    // No `sound`: the channel then uses the phone's default notification sound.
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });
  await Notifications.setNotificationChannelAsync('updates', {
    name: 'Ride updates',
    importance: Notifications.AndroidImportance.HIGH,
  });
}

async function send(token) {
  currentToken = token;
  await api.post('/me/push-token', { token });
}

// Asks for permission and registers this phone. Returns true when notifications are on.
export async function registerPush() {
  if (Platform.OS !== 'android' || inExpoGo) return false;
  try {
    await setUpChannels();
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') return false;
    const { data } = await Notifications.getDevicePushTokenAsync(); // the FCM token
    await send(data);
    return true;
  } catch {
    return false; // no google-services.json in this build, or Expo Go
  }
}

// Called on logout so the next person on this phone does not get the previous user's rides.
export async function unregisterPush() {
  if (inExpoGo) return;
  // Notifications already on screen belong to the user who is leaving.
  Notifications.dismissAllNotificationsAsync().catch(() => {});
  const token = currentToken;
  currentToken = null;
  if (!token) return;
  try {
    await api.post('/me/push-token/remove', { token });
  } catch {}
}

// Firebase can change the token at any time. onTap runs when the user taps a notification.
export function watchPush(onTap) {
  if (inExpoGo) return () => {};
  const a = Notifications.addPushTokenListener(({ data }) => send(data).catch(() => {}));
  const b = Notifications.addNotificationResponseReceivedListener(() => onTap());
  return () => {
    a.remove();
    b.remove();
  };
}
