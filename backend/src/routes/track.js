// Public, read-only view of one trip for the people a customer shared it with. No login: the long random
// token in the link is the key. It exposes only what family needs to follow along: where the car is, the
// vehicle and the driver's first name. Never phone numbers, the trip OTP, the fare or the customer's details.
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const cfg = require('../config');
const { HttpError } = require('../utils');

const router = express.Router();

router.use(rateLimit({ windowMs: 60 * 1000, limit: cfg.isProd ? 60 : 1000, standardHeaders: true, legacyHeaders: false }));

const LIVE = ['requested', 'assigned', 'arrived', 'started'];
const firstName = (n) => (n || '').trim().split(/\s+/)[0] || null;

router.get('/track/:token', async (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new HttpError(404, 'This link is not valid');
  const { rows } = await db.query(
    `SELECT r.id, r.status, r.pickup_address, r.pickup_lat, r.pickup_lng, r.drop_address, r.drop_lat, r.drop_lng,
            r.customer_name, r.scheduled_at,
            u.name AS driver_name, dr.vehicle_number, dr.vehicle_model, dr.lat AS driver_lat, dr.lng AS driver_lng,
            dr.last_seen,
            CASE WHEN dr.rating_count > 0 THEN ROUND(dr.rating_sum::numeric / dr.rating_count, 1) END AS driver_rating,
            EXTRACT(EPOCH FROM (now() - COALESCE(r.completed_at, r.created_at))) AS age_sec
     FROM rides r
     LEFT JOIN users u ON u.id = r.driver_id
     LEFT JOIN drivers dr ON dr.user_id = r.driver_id
     WHERE r.share_token = $1`,
    [token]
  );
  const r = rows[0];
  if (!r) throw new HttpError(404, 'This link is no longer active');
  // After the trip ends the link keeps working for a short while so family can see it arrived, then closes.
  if (!LIVE.includes(r.status) && r.status !== 'scheduled' && Number(r.age_sec) > cfg.shareLingerHours * 3600) {
    throw new HttpError(404, 'This trip has ended and the link has expired');
  }
  const withDriver = ['assigned', 'arrived', 'started', 'completed'].includes(r.status);
  res.set('Cache-Control', 'no-store').json({
    status: r.status,
    riderName: firstName(r.customer_name),
    pickup: { address: r.pickup_address, lat: r.pickup_lat, lng: r.pickup_lng },
    drop: { address: r.drop_address, lat: r.drop_lat, lng: r.drop_lng },
    scheduledAt: r.status === 'scheduled' ? r.scheduled_at : null,
    driver: withDriver
      ? {
          firstName: firstName(r.driver_name),
          vehicleNumber: r.vehicle_number,
          vehicleModel: r.vehicle_model,
          rating: r.driver_rating,
          // Position only while the trip is live.
          lat: LIVE.includes(r.status) ? r.driver_lat : null,
          lng: LIVE.includes(r.status) ? r.driver_lng : null,
          lastSeen: LIVE.includes(r.status) ? r.last_seen : null,
        }
      : null,
  });
});

module.exports = router;
