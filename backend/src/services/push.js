// Push notifications through Firebase Cloud Messaging, so a driver's phone rings even when the
// app is closed or the screen is locked. Best effort: a failed push never fails a ride.
// Without FIREBASE_SERVICE_ACCOUNT the whole thing is switched off and the live connection is used alone.
const fs = require('fs');
const db = require('../db');
const cfg = require('../config');

let messaging; // undefined = not tried yet, null = switched off

function getMessaging() {
  if (messaging !== undefined) return messaging;
  messaging = null;
  const src = cfg.firebaseServiceAccount;
  if (!src) return messaging;
  try {
    const { initializeApp, cert } = require('firebase-admin/app');
    const { getMessaging: messagingFor } = require('firebase-admin/messaging');
    const json = src.trim().startsWith('{') ? JSON.parse(src) : JSON.parse(fs.readFileSync(src, 'utf8'));
    messaging = messagingFor(initializeApp({ credential: cert(json) }, 'push'));
    console.log('Push notifications: on');
  } catch (e) {
    console.error('Push notifications are off:', e.message);
  }
  return messaging;
}

// Tests swap in a fake sender.
const setMessaging = (m) => {
  messaging = m;
};

const DEAD = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'];

async function saveToken(userId, token, platform = 'android') {
  // A token belongs to one phone, so it moves to whoever logged in last.
  await db.query(
    `INSERT INTO push_tokens (token, user_id, platform) VALUES ($1, $2, $3)
     ON CONFLICT (token) DO UPDATE SET user_id = $2, platform = $3, updated_at = now()`,
    [token, userId, platform]
  );
}

const removeToken = (userId, token) => db.query('DELETE FROM push_tokens WHERE token = $1 AND user_id = $2', [token, userId]);

// title/body may be a plain string (same for everyone) or { en, ta } to pick by the recipient's saved language.
const pickText = (v, lang) => (typeof v === 'string' ? v : v[lang] || v.en);

// kind: 'offer' rings like a phone call and expires with the offer; anything else is a normal notification.
async function sendToUser(userId, { title, body, data = {}, kind = 'info', ttlSec }) {
  try {
    const m = getMessaging();
    if (!m || !userId) return;
    const { rows } = await db.query(
      'SELECT t.token, u.language FROM push_tokens t JOIN users u ON u.id = t.user_id WHERE t.user_id = $1',
      [userId]
    );
    if (!rows.length) return;
    const lang = rows[0].language === 'en' ? 'en' : 'ta'; // matches the app's own default (see schema.sql)
    const tokens = rows.map((r) => r.token);
    const res = await m.sendEachForMulticast({
      tokens,
      notification: { title: pickText(title, lang), body: pickText(body, lang) },
      data: { ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])), type: kind },
      android: {
        priority: 'high',
        ...(ttlSec ? { ttl: ttlSec * 1000 } : {}), // an expired offer is not worth delivering late
        notification: { channelId: kind === 'offer' ? 'offers' : 'updates', sound: 'default' },
      },
    });
    const dead = tokens.filter((_, i) => !res.responses[i].success && DEAD.includes(res.responses[i].error?.code));
    if (dead.length) await db.query('DELETE FROM push_tokens WHERE token = ANY($1)', [dead]);
  } catch (e) {
    console.error('push', e.message);
  }
}

module.exports = { saveToken, removeToken, sendToUser, setMessaging };
