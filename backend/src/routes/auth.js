const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { sign, requireAuth } = require('../auth');
const { sendOtp, checkOtp } = require('../services/otp');
const { HttpError, camelize } = require('../utils');
const { z, phone } = require('./schemas');
const push = require('../services/push');
const rt = require('../realtime');
const accounts = require('../services/accounts');

const router = express.Router();

async function profile(user) {
  const out = { id: user.id, phone: user.phone, name: user.name, role: user.role, language: user.language };
  if (user.role === 'driver') {
    const { rows } = await db.query(
      `SELECT vehicle_type, vehicle_number, vehicle_model, seats, approved, status,
              (rejected_at IS NOT NULL AND NOT approved) AS rejected, reject_reason, submitted_at,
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
    .object({
      phone,
      otp: z.string().regex(/^\d{6}$/, 'Enter the 6-digit OTP'),
      name: z.string().trim().max(80).optional(),
      app: z.enum(['customer', 'driver']).optional(),
      register: z.boolean().optional(), // driver app: a new driver applying (needs a name)
    })
    .parse(req.body);
  await checkOtp(body.phone, body.otp);

  let { rows } = await db.query('SELECT * FROM users WHERE phone = $1', [body.phone]);
  // A new driver applies from the driver app. This only creates the application: they cannot go online
  // until the manager has allocated a vehicle and approved them.
  if (body.app === 'driver' && body.register && !rows[0]) {
    if (!body.name || body.name.length < 2) throw new HttpError(400, 'Enter your name to register');
    const created = await db.tx(async (c) => {
      const u = (await c.query(`INSERT INTO users (phone, name, role) VALUES ($1, $2, 'driver') RETURNING *`, [body.phone, body.name])).rows[0];
      await c.query('INSERT INTO drivers (user_id) VALUES ($1)', [u.id]);
      await c.query(`INSERT INTO driver_events (driver_id, action, note) VALUES ($1, 'applied', 'Registered in the driver app')`, [u.id]);
      return u;
    });
    rows = [created];
    rt.toAdmins('driver:applied', { driverId: created.id, name: created.name, resubmitted: false });
  }
  // The customer and driver apps are separate. Each one only lets its own kind of account in,
  // and the driver app never creates an account (drivers are added by the office).
  if (body.app === 'driver' && rows[0]?.role !== 'driver') {
    throw new HttpError(403, 'This number is not registered as a driver. Please call the office.');
  }
  if (body.app === 'customer' && rows[0] && rows[0].role !== 'customer') {
    throw new HttpError(403, 'This number belongs to a driver or office account. Please use the Sri Shanmuga Driver app.');
  }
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

// Office login for the admin and the dispatcher. The driver app only has room for the admin (the manager):
// dispatchers work on the office computer, so the driver app sends app: 'driver' and they are turned away.
router.post('/auth/admin-login', async (req, res) => {
  const body = z.object({ phone, password: z.string().min(1).max(200), app: z.enum(['driver']).optional() }).parse(req.body);
  const { rows } = await db.query(`SELECT * FROM users WHERE phone = $1 AND role IN ('admin','dispatcher') AND is_active`, [body.phone]);
  const user = rows[0];
  const ok = user?.password_hash && (await bcrypt.compare(body.password, user.password_hash));
  if (!ok) throw new HttpError(401, 'Wrong phone number or password');
  if (body.app === 'driver' && user.role !== 'admin') {
    throw new HttpError(403, 'Dispatchers sign in on the office computer, not in the driver app.');
  }
  res.json({ token: sign(user), user: await profile(user) });
});

/* ------------------------------------------------------ delete my account */

// Used by both apps (Account tab) and by the public page /delete-account. The person proves the phone number is
// theirs with an OTP, so no login is needed and a stolen phone cannot delete the account without the SIM.
router.post('/auth/delete-account/send-otp', async (req, res) => {
  const { phone: p } = z.object({ phone }).parse(req.body);
  // The same answer for a number we do not know, so this cannot be used to find out who has an account.
  if (!(await accounts.findDeletable(p))) return res.json({ ok: true });
  const devOtp = await sendOtp(p);
  res.json({ ok: true, ...(devOtp ? { devOtp } : {}) });
});

router.post('/auth/delete-account', async (req, res) => {
  const body = z.object({ phone, otp: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') }).parse(req.body);
  await checkOtp(body.phone, body.otp);
  const user = await accounts.findDeletable(body.phone);
  if (!user) throw new HttpError(404, 'No account found for this number');
  await accounts.deleteAccount(user.id);
  res.json({ ok: true });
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

/* ------------------------------------------------------------ saved places */

const MAX_PLACES = 8;
const placeLabel = z.string().trim().min(1).max(20);
const placeBody = z.object({
  address: z.string().trim().min(1).max(300),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

router.get('/me/places', requireAuth('customer'), async (req, res) => {
  const { rows } = await db.query(
    `SELECT label, address, lat, lng FROM saved_places WHERE user_id = $1
     ORDER BY (label = 'Home') DESC, (label = 'Work') DESC, updated_at DESC`,
    [req.user.id]
  );
  res.json(rows);
});

// Creates the place or replaces the one with this label (so "Home" can simply be set again).
router.put('/me/places/:label', requireAuth('customer'), async (req, res) => {
  const label = placeLabel.parse(decodeURIComponent(req.params.label));
  const b = placeBody.parse(req.body);
  const existing = await db.query('SELECT 1 FROM saved_places WHERE user_id = $1 AND label = $2', [req.user.id, label]);
  if (!existing.rowCount) {
    const n = await db.query('SELECT COUNT(*)::int AS n FROM saved_places WHERE user_id = $1', [req.user.id]);
    if (n.rows[0].n >= MAX_PLACES) throw new HttpError(409, `You can save up to ${MAX_PLACES} places. Remove one first.`);
  }
  const { rows } = await db.query(
    `INSERT INTO saved_places (user_id, label, address, lat, lng) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (user_id, label) DO UPDATE SET address = $3, lat = $4, lng = $5, updated_at = now()
     RETURNING label, address, lat, lng`,
    [req.user.id, label, b.address, b.lat, b.lng]
  );
  res.json(rows[0]);
});

router.get('/me/recent', requireAuth('customer'), async (req, res) => {
  const { rows } = await db.query('SELECT address, lat, lng FROM recent_places WHERE user_id = $1 ORDER BY used_at DESC LIMIT 8', [req.user.id]);
  res.json(rows);
});

// Remembers a place the customer picked, newest first; only the latest 10 are kept.
router.post('/me/recent', requireAuth('customer'), async (req, res) => {
  const b = placeBody.parse(req.body);
  await db.query(
    `INSERT INTO recent_places (user_id, address, lat, lng) VALUES ($1,$2,$3,$4)
     ON CONFLICT (user_id, address) DO UPDATE SET lat = $3, lng = $4, used_at = now()`,
    [req.user.id, b.address, b.lat, b.lng]
  );
  await db.query(
    `DELETE FROM recent_places WHERE user_id = $1 AND address NOT IN
       (SELECT address FROM recent_places WHERE user_id = $1 ORDER BY used_at DESC LIMIT 10)`,
    [req.user.id]
  );
  res.json({ ok: true });
});

router.delete('/me/places/:label', requireAuth('customer'), async (req, res) => {
  const label = placeLabel.parse(decodeURIComponent(req.params.label));
  await db.query('DELETE FROM saved_places WHERE user_id = $1 AND label = $2', [req.user.id, label]);
  res.json({ ok: true });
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
