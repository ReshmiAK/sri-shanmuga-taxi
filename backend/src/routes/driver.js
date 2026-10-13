const express = require('express');
const db = require('../db');
const cfg = require('../config');
const rt = require('../realtime');
const { requireAuth } = require('../auth');
const { HttpError, camelize, haversineKm, round1 } = require('../utils');
const rides = require('../services/rides');
const { z } = require('./schemas');

const router = express.Router();
router.use(requireAuth('driver'));

const idParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid id');
  return id;
};
const out = (ride) => rides.present(ride, 'driver');

router.post('/status', async (req, res) => {
  const b = z
    .object({ online: z.boolean(), lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional() })
    .parse(req.body);

  let status;
  if (b.online) {
    const { rows } = await db.query(
      `UPDATE drivers SET status = 'online', last_seen = now(), lat = COALESCE($2, lat), lng = COALESCE($3, lng)
       WHERE user_id = $1 AND approved AND status IN ('offline','online') RETURNING status`,
      [req.user.id, b.lat ?? null, b.lng ?? null]
    );
    if (!rows[0]) {
      const cur = (await db.query('SELECT approved, status FROM drivers WHERE user_id = $1', [req.user.id])).rows[0];
      if (!cur) throw new HttpError(404, 'Driver profile missing. Please call the office.');
      if (!cur.approved) throw new HttpError(403, 'Your account is not approved yet. Please call the office.');
      throw new HttpError(409, 'Finish your current ride first');
    }
    status = rows[0].status;
  } else {
    const { rows } = await db.query(
      `UPDATE drivers SET status = 'offline' WHERE user_id = $1 AND status <> 'busy' RETURNING status`,
      [req.user.id]
    );
    if (!rows[0]) throw new HttpError(409, 'Finish your current ride before going offline');
    status = rows[0].status;
  }
  rt.toAdmins('driver:status', { driverId: req.user.id, status });
  res.json({ status });
});

// HTTP fallback for when the socket is not connected.
router.post('/location', async (req, res) => {
  const b = z
    .object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), heading: z.number().optional() })
    .parse(req.body);
  await rt.handleLocation(req.user.id, b);
  res.json({ ok: true });
});

router.get('/earnings', async (req, res) => {
  const { rows } = await db.query(
    `WITH t AS (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS today)
     SELECT
       COUNT(*) FILTER (WHERE d = t.today) AS today_trips,
       COALESCE(SUM(fare_final) FILTER (WHERE d = t.today), 0) AS today_gross,
       COALESCE(SUM(commission) FILTER (WHERE d = t.today), 0) AS today_commission,
       COUNT(*) FILTER (WHERE d >= t.today - 6) AS week_trips,
       COALESCE(SUM(fare_final) FILTER (WHERE d >= t.today - 6), 0) AS week_gross,
       COALESCE(SUM(commission) FILTER (WHERE d >= t.today - 6), 0) AS week_commission
     FROM t
     LEFT JOIN (
       SELECT (completed_at AT TIME ZONE 'Asia/Kolkata')::date AS d, fare_final, commission
       FROM rides WHERE driver_id = $1 AND status = 'completed'
     ) x ON TRUE`,
    [req.user.id]
  );
  const r = rows[0];
  res.json({
    today: { trips: r.today_trips, gross: r.today_gross, commission: r.today_commission, net: r.today_gross - r.today_commission },
    week: { trips: r.week_trips, gross: r.week_gross, commission: r.week_commission, net: r.week_gross - r.week_commission },
  });
});

// For a phone that opened from a push notification and missed the live offer event.
router.get('/offer', async (req, res) => {
  const o = rides.currentOffer(req.user.id);
  if (!o) return res.json(null);
  const ride = await rides.getRide(o.rideId);
  if (!ride || ride.status !== 'requested') return res.json(null);
  const km = haversineKm(
    (await db.query('SELECT lat, lng FROM drivers WHERE user_id = $1', [req.user.id])).rows[0] || {},
    { lat: ride.pickup_lat, lng: ride.pickup_lng }
  );
  res.json({ ride: out(ride), pickupDistanceKm: Number.isFinite(km) ? round1(km) : null, expiresInSec: o.expiresInSec });
});

router.post('/rides/:id/accept', async (req, res) => res.json(out(await rides.acceptOffer(idParam(req), req.user.id))));

router.post('/rides/:id/reject', async (req, res) => {
  rides.rejectOffer(idParam(req), req.user.id);
  res.json({ ok: true });
});

router.post('/rides/:id/arrived', async (req, res) => res.json(out(await rides.markArrived(idParam(req), req.user.id))));

router.post('/rides/:id/start', async (req, res) => {
  const { otp } = z.object({ otp: z.string().regex(/^\d{4}$/, 'Enter the 4-digit trip OTP') }).parse(req.body);
  res.json(out(await rides.startRide(idParam(req), req.user.id, otp)));
});

router.post('/rides/:id/complete', async (req, res) => {
  const b = z
    .object({
      // A custom message is shown to the driver as written, so keep it plain.
      extraCharges: z
        .number()
        .min(0)
        .refine((v) => v <= cfg.extraChargesMax, { message: `Toll and parking can be at most ₹${cfg.extraChargesMax}. Please call the office if it was more.` })
        .default(0),
      waitingMin: z
        .number()
        .min(0)
        .refine((v) => v <= cfg.waitingMaxMin, { message: `Waiting time can be at most ${cfg.waitingMaxMin} minutes. Please call the office if it was more.` })
        .default(0),
      paymentMethod: z.enum(['cash', 'upi']).optional(),
    })
    .parse(req.body || {});
  res.json(out(await rides.completeRide(idParam(req), req.user.id, b)));
});

module.exports = router;
