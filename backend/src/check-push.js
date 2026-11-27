// Checks the Firebase setup without starting the server.
//   npm run check-push                 checks FIREBASE_SERVICE_ACCOUNT loads, and that each app (customer and driver)
//                                      has a google-services.json for its own package name in the same project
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

  // Each app's google-services.json must belong to the same project and list that app's package name.
  // One file can hold both apps: add the second Android app in Firebase and download the file again.
  const problems = [];
  for (const app of ['mobile-customer', 'mobile-driver']) {
    const dir = path.join(__dirname, '../..', app);
    const gsPath = path.join(dir, 'google-services.json');
    const want = require(path.join(dir, 'app.config.js')).android.package;
    if (!fs.existsSync(gsPath)) {
      problems.push(`${app}: no google-services.json (needed to build the app, not to run the server)`);
      continue;
    }
    const gs = JSON.parse(fs.readFileSync(gsPath, 'utf8'));
    const pkgs = (gs.client || []).map((c) => c.client_info?.android_client_info?.package_name);
    if (gs.project_info?.project_id !== json.project_id) {
      problems.push(`${app}: google-services.json is from project ${gs.project_info?.project_id}, the service account is from ${json.project_id}`);
    } else if (!pkgs.includes(want)) {
      problems.push(`${app}: google-services.json only has ${pkgs.join(', ')} but this app is ${want}. In Firebase add an Android app named ${want}, download google-services.json again and copy it into ${app}/ (and the other app's folder).`);
    } else {
      console.log(`${app}: OK (${want}, project ${gs.project_info.project_id}). Push will be on in a build.`);
    }
  }
  problems.forEach((p) => console.log(`NOT READY - ${p}`));
  if (problems.length) process.exitCode = 1;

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
