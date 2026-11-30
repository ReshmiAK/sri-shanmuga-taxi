const express = require('express');
const crypto = require('crypto');
const cfg = require('../config');
const db = require('../db');
const { requireAuth } = require('../auth');
const { HttpError, camelize, haversineKm } = require('../utils');
const fare = require('../services/fare');
const geo = require('../services/geo');
const maps = require('../services/maps');
const rides = require('../services/rides');
const S = require('./schemas');

const router = express.Router();
const auth = requireAuth();

const idParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid id');
  return id;
};

const audience = (user) => (user.role === 'admin' || user.role === 'dispatcher' ? 'admin' : user.role);

router.get('/fares', auth, async (_req, res) => {
  const rules = await fare.getRules();
  res.json(rules.map(({ sort_order, active, ...r }) => camelize(r)));
});

router.post('/rides/estimate', requireAuth('customer'), async (req, res) => {
  const b = S.estimate.parse(req.body);
  const q = await fare.quote({ ...b, when: b.scheduledAt ? new Date(b.scheduledAt) : new Date() });
  res.json({ distanceKm: q.route.distanceKm, durationMin: q.route.durationMin, routeSource: q.route.source, options: q.options });
});

router.post('/rides', requireAuth('customer'), async (req, res) => {
  const b = S.booking.parse(req.body);
  if (!req.user.name) throw new HttpError(400, 'Please add your name first');
  const ride = await rides.createRide({
    ...b,
    source: 'app',
    customer: { id: req.user.id, name: req.user.name, phone: req.user.phone },
  });
  res.status(201).json(rides.present(ride, 'customer'));
});

router.get('/rides', requireAuth('customer', 'driver'), async (req, res) => {
  const col = req.user.role === 'driver' ? 'driver_id' : 'customer_id';
  const { rows } = await db.query(`${rides.SELECT} WHERE r.${col} = $1 ORDER BY r.created_at DESC LIMIT 50`, [req.user.id]);
  res.json(rows.map((r) => rides.present(r, audience(req.user))));
});

router.get('/rides/active', requireAuth('customer', 'driver'), async (req, res) => {
  const col = req.user.role === 'driver' ? 'driver_id' : 'customer_id';
  const { rows } = await db.query(
    `${rides.SELECT} WHERE r.${col} = $1 AND r.status = ANY($2) ORDER BY r.created_at DESC LIMIT 1`,
    [req.user.id, [...rides.ACTIVE]]
  );
  res.json(rows[0] ? rides.present(rows[0], audience(req.user)) : null);
});

router.get('/rides/:id', auth, async (req, res) => {
  const ride = await rides.getRide(idParam(req));
  const mine = ride && (ride.customer_id === req.user.id || ride.driver_id === req.user.id);
  if (!ride || (!mine && !['admin', 'dispatcher'].includes(req.user.role))) throw new HttpError(404, 'Ride not found');
  res.json(rides.present(ride, audience(req.user)));
});

router.post('/rides/:id/cancel', auth, async (req, res) => {
  const { reason } = S.z.object({ reason: S.z.string().trim().max(200).optional() }).parse(req.body || {});
  const ride = await rides.cancelRide(idParam(req), req.user, reason);
  res.json(rides.present(ride, audience(req.user)));
});

// Switches on a family-visible live link for this trip (or returns the one already on).
router.post('/rides/:id/share', requireAuth('customer'), async (req, res) => {
  const id = idParam(req);
  const ride = await rides.getRide(id);
  if (!ride || ride.customer_id !== req.user.id) throw new HttpError(404, 'Ride not found');
  if (!['scheduled', 'requested', 'assigned', 'arrived', 'started'].includes(ride.status)) {
    throw new HttpError(409, 'This trip has ended, so it cannot be shared any more');
  }
  let token = ride.share_token;
  if (!token) {
    token = crypto.randomBytes(18).toString('base64url'); // 24 characters, about 144 bits
    await db.query('UPDATE rides SET share_token = $2 WHERE id = $1', [id, token]);
  }
  const path = `/t/${token}`;
  res.json({ token, path, url: cfg.publicUrl ? cfg.publicUrl + path : null });
});

// Switches the link off. Anyone holding it sees "no longer active".
router.post('/rides/:id/unshare', requireAuth('customer'), async (req, res) => {
  const id = idParam(req);
  const r = await db.query('UPDATE rides SET share_token = NULL WHERE id = $1 AND customer_id = $2', [id, req.user.id]);
  if (!r.rowCount) throw new HttpError(404, 'Ride not found');
  res.json({ ok: true });
});

// Free drivers near a ride that is still looking for one, so a waiting customer can choose.
router.get('/rides/:id/drivers', requireAuth('customer'), async (req, res) => {
  res.json(await rides.suggestDrivers(idParam(req), req.user.id));
});

router.post('/rides/:id/request-driver', requireAuth('customer'), async (req, res) => {
  const { driverId } = S.z.object({ driverId: S.z.number().int().positive() }).parse(req.body);
  res.json(await rides.requestDriver(idParam(req), req.user.id, driverId));
});

// A suggested driver's photo, only while the customer is choosing between them.
router.get('/rides/:id/drivers/:driverId/photo', requireAuth('customer'), async (req, res) => {
  const driverId = Number(req.params.driverId);
  const list = await rides.suggestDrivers(idParam(req), req.user.id);
  if (!list.some((d) => d.id === driverId && d.hasPhoto)) throw new HttpError(404, 'No photo');
  const { rows } = await db.query(`SELECT mime, data FROM driver_documents WHERE driver_id = $1 AND kind = 'photo'`, [driverId]);
  if (!rows[0]) throw new HttpError(404, 'No photo');
  res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, max-age=300' }).send(rows[0].data);
});

router.post('/rides/:id/rate', requireAuth('customer'), async (req, res) => {
  const b = S.z
    .object({ rating: S.z.number().int().min(1).max(5), review: S.z.string().trim().max(300).optional() })
    .parse(req.body);
  const ride = await rides.rateRide(idParam(req), req.user.id, b.rating, b.review);
  res.json(rides.present(ride, 'customer'));
});

// Online drivers near the customer, for the cars shown on the booking map. No names or numbers.
router.get('/drivers/nearby', requireAuth('customer'), async (req, res) => {
  const { lat, lng } = S.z.object({ lat: S.z.coerce.number().min(-90).max(90), lng: S.z.coerce.number().min(-180).max(180) }).parse(req.query);
  const { rows } = await db.query(
    `SELECT user_id, lat, lng, vehicle_type FROM drivers
     WHERE approved AND status = 'online' AND lat IS NOT NULL AND last_seen > now() - interval '2 minutes'`
  );
  const near = rows
    .map((d) => ({ id: d.user_id, lat: d.lat, lng: d.lng, vehicleType: d.vehicle_type, km: haversineKm(d, { lat, lng }) }))
    .filter((d) => d.km <= 15)
    .sort((a, b) => a.km - b.km)
    .slice(0, 20);
  res.json(near.map(({ km, ...d }) => ({ ...d, etaMin: Math.max(1, Math.round((km / 30) * 60)) })));
});

// One person can look up places at a limited pace, so nobody can use up the shared allowance of the search services.
const placesLimiter = require('express-rate-limit')({
  windowMs: 60 * 1000,
  limit: cfg.isProd ? 90 : 1000,
  keyGenerator: (req) => `user:${req.user.id}`,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new HttpError(429, 'Too many searches. Please wait a moment.')),
});

router.get('/places/search', auth, placesLimiter, async (req, res) => {
  const { q } = S.z.object({ q: S.z.string().trim().min(3).max(100) }).parse(req.query);
  res.json(await geo.searchPlaces(q));
});

router.get('/places/reverse', auth, placesLimiter, async (req, res) => {
  const { lat, lng } = S.z.object({ lat: S.z.coerce.number().min(-90).max(90), lng: S.z.coerce.number().min(-180).max(180) }).parse(req.query);
  res.json(await geo.reverse(lat, lng));
});

router.get('/places/route', auth, async (req, res) => {
  const lat = S.z.coerce.number().min(-90).max(90);
  const lng = S.z.coerce.number().min(-180).max(180);
  const q = S.z.object({ fromLat: lat, fromLng: lng, toLat: lat, toLng: lng }).parse(req.query);
  res.json(await maps.getPath({ lat: q.fromLat, lng: q.fromLng }, { lat: q.toLat, lng: q.toLng }));
});

module.exports = router;
