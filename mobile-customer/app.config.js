const fs = require('fs');
const googleServices = process.env.GOOGLE_SERVICES_JSON || './google-services.json';
const PACKAGE = 'in.shanmugataxi.app'; // change to your own before publishing; it cannot be changed later

// google-services.json can hold several Android apps. Use it only when it has one for this package.
function hasFirebaseClient(file, pkg) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')).client.some((c) => c.client_info?.android_client_info?.package_name === pkg);
  } catch {
    return false;
  }
}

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
    package: PACKAGE,
    versionCode: 1,
    adaptiveIcon: {
      backgroundColor: '#F6C90E',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    permissions: ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS'],
    // Firebase config for push notifications. Without a file for this package the app still builds, just with no push.
    ...(hasFirebaseClient(googleServices, PACKAGE) ? { googleServicesFile: googleServices } : {}),
  },
  plugins: [
    ['expo-location', { locationWhenInUsePermission: 'Your location is used to set the pickup point and show nearby cars.' }],
    ['react-native-maps', { androidGoogleMapsApiKey: process.env.GOOGLE_MAPS_ANDROID_KEY || '' }],
    'expo-secure-store',
    ['expo-notifications', { color: '#F6C90E' }],
    // Test builds only (eas.json 'preview'): allow plain http so a phone can reach the backend on your Wi-Fi.
    ...(process.env.ALLOW_CLEARTEXT === 'true' ? [['expo-build-properties', { android: { usesCleartextTraffic: true } }]] : []),
  ],
  extra: { eas: { projectId: '509ee0b8-714b-4bbb-b956-445b9fe97dd7' } },
};
