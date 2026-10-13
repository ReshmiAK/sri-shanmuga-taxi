const fs = require('fs');
const googleServices = process.env.GOOGLE_SERVICES_JSON || './google-services.json';

// Values come from environment variables so no secret is committed.
// GOOGLE_MAPS_ANDROID_KEY is baked into the app at build time.
module.exports = {
  name: 'Sri Shanmuga Taxi',
  slug: 'shanmuga-taxi',
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'light',
  android: {
    package: 'in.shanmugataxi.app', // change to your own before publishing; it cannot be changed later
    versionCode: 1,
    adaptiveIcon: {
      backgroundColor: '#F6C90E',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    permissions: ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS'],
    // Firebase config for push notifications. Without the file the app still builds, just with no push.
    ...(fs.existsSync(googleServices) ? { googleServicesFile: googleServices } : {}),
  },
  plugins: [
    ['expo-location', { isAndroidBackgroundLocationEnabled: true, isAndroidForegroundServiceEnabled: true, locationAlwaysAndWhenInUsePermission: 'Drivers need location all the time to receive ride offers when the app is closed.', locationWhenInUsePermission: 'Your location is used to set the pickup point and, for drivers, to receive nearby rides.' }],
    ['react-native-maps', { androidGoogleMapsApiKey: process.env.GOOGLE_MAPS_ANDROID_KEY || '' }],
    'expo-secure-store',
    ['expo-notifications', { color: '#F6C90E' }],
    // Test builds only (eas.json 'preview'): allow plain http so a phone can reach the backend on your Wi-Fi.
    ...(process.env.ALLOW_CLEARTEXT === 'true' ? [['expo-build-properties', { android: { usesCleartextTraffic: true } }]] : []),
  ],
  extra: { eas: { projectId: '509ee0b8-714b-4bbb-b956-445b9fe97dd7' } },
};
