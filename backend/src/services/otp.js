const crypto = require('crypto');
const db = require('../db');
const cfg = require('../config');
const { HttpError } = require('../utils');

const TTL_MIN = 5;
const RESEND_SEC = 30;
const MAX_ATTEMPTS = 5;

const hash = (phone, code) =>
  crypto.createHmac('sha256', cfg.jwtSecret).update(`${phone}:${code}`).digest('hex');

async function deliver(phone, code) {
  const { authKey, templateId } = cfg.msg91;
  if (authKey && templateId) {
    // MSG91 OTP API. Indian SMS needs DLT registration and an approved template.
    const url = new URL('https://control.msg91.com/api/v5/otp');
    url.searchParams.set('template_id', templateId);
    url.searchParams.set('mobile', `91${phone}`);
    url.searchParams.set('authkey', authKey);
    url.searchParams.set('otp', code);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(8000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.type === 'error') {
      console.error('MSG91 error', res.status, body);
      throw new HttpError(502, 'Could not send the OTP right now. Please try again.');
    }
    return;
  }
  if (!cfg.otpDevMode) throw new HttpError(503, 'SMS is not configured on the server');
  console.log(`[dev] OTP for ${phone}: ${code}`);
}

async function sendOtp(phone) {
  const { rows } = await db.query('SELECT sent_at FROM otps WHERE phone = $1', [phone]);
  if (rows[0] && Date.now() - new Date(rows[0].sent_at).getTime() < RESEND_SEC * 1000) {
    throw new HttpError(429, `Please wait ${RESEND_SEC} seconds before asking for another OTP`);
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await db.query(
    `INSERT INTO otps (phone, code_hash, expires_at, attempts, sent_at)
     VALUES ($1, $2, now() + ($3 || ' minutes')::interval, 0, now())
     ON CONFLICT (phone) DO UPDATE
       SET code_hash = $2, expires_at = now() + ($3 || ' minutes')::interval, attempts = 0, sent_at = now()`,
    [phone, hash(phone, code), String(TTL_MIN)]
  );
  await deliver(phone, code);
  return cfg.otpDevMode ? code : undefined;
}

async function checkOtp(phone, code) {
  const { rows } = await db.query('SELECT * FROM otps WHERE phone = $1', [phone]);
  const row = rows[0];
  if (!row || new Date(row.expires_at) < new Date()) throw new HttpError(400, 'OTP expired. Ask for a new one.');
  if (row.attempts >= MAX_ATTEMPTS) throw new HttpError(429, 'Too many wrong attempts. Ask for a new OTP.');
  const ok = crypto.timingSafeEqual(Buffer.from(hash(phone, code)), Buffer.from(row.code_hash));
  if (!ok) {
    await db.query('UPDATE otps SET attempts = attempts + 1 WHERE phone = $1', [phone]);
    throw new HttpError(400, 'Wrong OTP');
  }
  await db.query('DELETE FROM otps WHERE phone = $1', [phone]);
}

module.exports = { sendOtp, checkOtp };
