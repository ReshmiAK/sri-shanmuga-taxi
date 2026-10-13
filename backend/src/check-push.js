// Checks the Firebase setup without starting the server.
//   npm run check-push                 checks FIREBASE_SERVICE_ACCOUNT loads and matches the app's package name
//   npm run check-push -- <fcm-token>  also sends a real test notification to that phone
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

async function main() {
  const src = cfg.firebaseServiceAccount;
  if (!src) throw new Error('FIREBASE_SERVICE_ACCOUNT is empty in backend/.env');
  let json;
  try {
    json = src.trim().startsWith('{') ? JSON.parse(src) : JSON.parse(fs.readFileSync(src, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read the service-account file (${e.message}). Check the path in FIREBASE_SERVICE_ACCOUNT.`);
  }
  if (json.type !== 'service_account' || !json.private_key || !json.client_email) {
    throw new Error('That file is not a service-account key. Download it from Firebase: Project settings > Service accounts > Generate new private key.');
  }
  console.log(`Service account OK. Firebase project: ${json.project_id}`);

  // The app's google-services.json must belong to the same project and the same package name.
  const gsPath = process.env.GOOGLE_SERVICES_JSON || path.join(__dirname, '../../mobile/google-services.json');
  if (fs.existsSync(gsPath)) {
    const gs = JSON.parse(fs.readFileSync(gsPath, 'utf8'));
    const pkgs = (gs.client || []).map((c) => c.client_info?.android_client_info?.package_name);
    console.log(`google-services.json OK. Project: ${gs.project_info?.project_id}, package: ${pkgs.join(', ')}`);
    if (gs.project_info?.project_id !== json.project_id) throw new Error('The service account and google-services.json are from different Firebase projects.');
    const want = require('../../mobile/app.config.js').android.package;
    if (!pkgs.includes(want)) throw new Error(`google-services.json is for ${pkgs.join(', ')} but the app is ${want} (mobile/app.config.js).`);
  } else {
    console.log(`No google-services.json found at ${gsPath} (needed to build the app, not to run the server).`);
  }

  const { initializeApp, cert } = require('firebase-admin/app');
  const { getMessaging } = require('firebase-admin/messaging');
  const token = process.argv[2];
  if (!token) return console.log('Add a phone token to send a test notification: npm run check-push -- <token>');
  const id = await getMessaging(initializeApp({ credential: cert(json) }, 'check')).send({
    token,
    notification: { title: 'Sri Shanmuga Taxi', body: 'Push notifications are working.' },
    android: { priority: 'high', notification: { channelId: 'updates', sound: 'default' } },
  });
  console.log(`Test notification sent (${id}). It should appear on the phone now.`);
}

main().catch((e) => {
  console.error(`\n${e.code ? e.code + ': ' : ''}${e.message}`);
  process.exit(1);
});
