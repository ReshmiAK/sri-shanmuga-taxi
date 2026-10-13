const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { sign, requireAuth } = require('../auth');
const { sendOtp, checkOtp } = require('../services/otp');
const { HttpError, camelize } = require('../utils');
const { z, phone } = require('./schemas');
const push = require('../services/push');

const router = express.Router();

async function profile(user) {
  const out = { id: user.id, phone: user.phone, name: user.name, role: user.role, language: user.language };
  if (user.role === 'driver') {
    const { rows } = await db.query(
      `SELECT vehicle_type, vehicle_number, vehicle_model, seats, approved, status,
              CASE WHEN rating_count > 0 THEN ROUND(rating_sum::numeric / rating_count, 1) END AS rating
       FROM drivers WHERE user_id = $1`,
      [user.id]
    );
    out.driver = camelize(rows[0] || null);
  }
  return out;
}

router.post('/auth/send-otp', async (req, res) => {
  const { phone: p } = z.object({ phone }).parse(req.body);
  const devOtp = await sendOtp(p);
  res.json({ ok: true, ...(devOtp ? { devOtp } : {}) });
});

router.post('/auth/verify-otp', async (req, res) => {
  const body = z
    .object({ phone, otp: z.string().regex(/^\d{6}$/, 'Enter the 6-digit OTP'), name: z.string().trim().max(80).optional() })
    .parse(req.body);
  await checkOtp(body.phone, body.otp);

  let { rows } = await db.query('SELECT * FROM users WHERE phone = $1', [body.phone]);
  if (!rows[0]) {
    rows = (
      await db.query(`INSERT INTO users (phone, name, role) VALUES ($1, $2, 'customer') RETURNING *`, [body.phone, body.name || null])
    ).rows;
  } else if (!rows[0].name && body.name) {
    rows = (await db.query('UPDATE users SET name = $2 WHERE id = $1 RETURNING *', [rows[0].id, body.name])).rows;
  }
  const user = rows[0];
  if (!user.is_active) throw new HttpError(403, 'This account is blocked. Please call the office.');
  res.json({ token: sign(user), user: await profile(user) });
});

router.post('/auth/admin-login', async (req, res) => {
  const body = z.object({ phone, password: z.string().min(1).max(200) }).parse(req.body);
  const { rows } = await db.query(`SELECT * FROM users WHERE phone = $1 AND role = 'admin' AND is_active`, [body.phone]);
  const user = rows[0];
  const ok = user?.password_hash && (await bcrypt.compare(body.password, user.password_hash));
  if (!ok) throw new HttpError(401, 'Wrong phone number or password');
  res.json({ token: sign(user), user: await profile(user) });
});

router.get('/me', requireAuth(), async (req, res) => res.json(await profile(req.user)));

router.patch('/me', requireAuth(), async (req, res) => {
  const body = z
    .object({ name: z.string().trim().min(1).max(80).optional(), language: z.enum(['ta', 'en']).optional() })
    .parse(req.body);
  const { rows } = await db.query(
    'UPDATE users SET name = COALESCE($2, name), language = COALESCE($3, language) WHERE id = $1 RETURNING *',
    [req.user.id, body.name ?? null, body.language ?? null]
  );
  res.json(await profile(rows[0]));
});

router.post('/me/push-token', requireAuth(), async (req, res) => {
  const { token } = z.object({ token: z.string().min(20).max(4096) }).parse(req.body);
  await push.saveToken(req.user.id, token);
  res.json({ ok: true });
});

router.post('/me/push-token/remove', requireAuth(), async (req, res) => {
  const { token } = z.object({ token: z.string().min(20).max(4096) }).parse(req.body);
  await push.removeToken(req.user.id, token);
  res.json({ ok: true });
});

module.exports = router;
