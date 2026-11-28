const express = require('express');
const db = require('../db');
const cfg = require('../config');
const rt = require('../realtime');
const { requireAuth } = require('../auth');
const { HttpError, camelize, haversineKm, round1 } = require('../utils');
const rides = require('../services/rides');
const { z } = require('./schemas');
const { rawFile, uploadedFile } = require('./uploads');

const router = express.Router();
router.use(requireAuth('driver'));

const idParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid id');
  return id;
};
const out = (ride) => rides.present(ride, 'driver');

/* ------------------------------------------------------- the driver's own application */

// A new driver fills in their licence details and uploads their photo and licence here. The vehicle (and its
// RC and insurance) belong to the company, so the manager allocates and checks those. Once approved, the
// details are locked: changes then go through the office.
const APPLICANT_DOCS = ['photo', 'licence'];

const logEvent = (driverId, action, note) =>
  db.query('INSERT INTO driver_events (driver_id, action, note) VALUES ($1, $2, $3)', [driverId, action, note ?? null]);

async function myApplication(userId) {
  const { rows } = await db.query(
    `SELECT d.approved, d.approved_at, d.rejected_at, d.reject_reason, d.licence_no, d.licence_expiry::text AS licence_expiry,
            d.submitted_at, d.vehicle_id, d.vehicle_number, d.vehicle_model,
            COALESCE((SELECT array_agg(kind) FROM driver_documents x WHERE x.driver_id = d.user_id AND x.kind IN ('photo','licence')), '{}') AS documents
     FROM drivers d WHERE d.user_id = $1`,
    [userId]
  );
  const d = rows[0];
  if (!d) throw new HttpError(404, 'Driver profile missing. Please call the office.');
  const reviewStatus = d.approved ? 'approved' : d.rejected_at ? 'rejected' : d.approved_at ? 'suspended' : 'pending';
  return camelize({
    review_status: reviewStatus,
    reject_reason: d.reject_reason,
    licence_no: d.licence_no,
    licence_expiry: d.licence_expiry,
    documents: d.documents,
    submitted_at: d.submitted_at,
    vehicle_number: d.vehicle_number,
    vehicle_model: d.vehicle_model,
    locked: d.approved,
  });
}

const notLocked = async (userId) => {
  const a = await myApplication(userId);
  if (a.locked) throw new HttpError(409, 'Your details are locked because you are approved. Please call the office to change them.');
  return a;
};

router.get('/application', async (req, res) => res.json(await myApplication(req.user.id)));

router.patch('/application', async (req, res) => {
  await notLocked(req.user.id);
  const b = z
    .object({
      licenceNo: z.string().trim().min(3, 'Enter your licence number').max(40),
      licenceExpiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Licence expiry must look like 2030-12-31'),
    })
    .parse(req.body);
  await db.query('UPDATE drivers SET licence_no = $2, licence_expiry = $3 WHERE user_id = $1', [req.user.id, b.licenceNo.toUpperCase(), b.licenceExpiry]);
  res.json(await myApplication(req.user.id));
});

router.put('/documents/:kind', rawFile, async (req, res) => {
  await notLocked(req.user.id);
  if (!APPLICANT_DOCS.includes(req.params.kind)) throw new HttpError(400, `You can upload: ${APPLICANT_DOCS.join(', ')}`);
  const { mime, body } = uploadedFile(req);
  await db.query(
    `INSERT INTO driver_documents (driver_id, kind, mime, data, uploaded_by) VALUES ($1,$2,$3,$4,$1)
     ON CONFLICT (driver_id, kind) DO UPDATE SET mime = $3, data = $4, uploaded_by = $1, uploaded_at = now()`,
    [req.user.id, req.params.kind, mime, body]
  );
  await logEvent(req.user.id, 'document', req.params.kind);
  res.json(await myApplication(req.user.id));
});

router.get('/documents/:kind', async (req, res) => {
  if (!APPLICANT_DOCS.includes(req.params.kind)) throw new HttpError(400, 'Unknown document');
  const { rows } = await db.query('SELECT mime, data FROM driver_documents WHERE driver_id = $1 AND kind = $2', [req.user.id, req.params.kind]);
  if (!rows[0]) throw new HttpError(404, 'Not uploaded yet');
  res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, no-store' }).send(rows[0].data);
});

// "I am done": tells the manager the application is ready to review. A rejected or suspended driver can
// fix things and send it again, which puts them back in the manager's pending list.
router.post('/application/submit', async (req, res) => {
  const a = await notLocked(req.user.id);
  const missing = [
    ...APPLICANT_DOCS.filter((k) => !a.documents.includes(k)).map((k) => (k === 'photo' ? 'your photo' : 'your licence')),
    ...(a.licenceNo ? [] : ['your licence number']),
    ...(a.licenceExpiry ? [] : ['your licence expiry date']),
  ];
  if (missing.length) throw new HttpError(409, `Please add ${missing.join(', ')} first`);
  const today = (await db.query(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d`)).rows[0].d;
  if (a.licenceExpiry < today) throw new HttpError(409, 'Your licence has expired. Enter the renewed expiry date.');
  const resubmitted = a.reviewStatus !== 'pending' || !!a.submittedAt;
  await db.query(`UPDATE drivers SET submitted_at = now(), rejected_at = NULL, reject_reason = NULL WHERE user_id = $1`, [req.user.id]);
  await logEvent(req.user.id, 'submitted', resubmitted ? 'Sent again for review' : 'Application sent for review');
  rt.toAdmins('driver:applied', { driverId: req.user.id, name: req.user.name, resubmitted });
  res.json(await myApplication(req.user.id));
});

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
      const cur = (await db.query('SELECT approved, status, rejected_at FROM drivers WHERE user_id = $1', [req.user.id])).rows[0];
      if (!cur) throw new HttpError(404, 'Driver profile missing. Please call the office.');
      if (cur.rejected_at) throw new HttpError(403, 'Your application was not accepted. Please call the office.');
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
  res.json({ ride: out(await rides.rideForDriver(ride, req.user.id)), pickupDistanceKm: Number.isFinite(km) ? round1(km) : null, expiresInSec: o.expiresInSec });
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
