const express = require('express');
const db = require('../db');
const rt = require('../realtime');
const { requireAuth } = require('../auth');
const { HttpError, camelize } = require('../utils');
const fare = require('../services/fare');
const rides = require('../services/rides');
const S = require('./schemas');

const router = express.Router();
router.use(requireAuth('admin'));

const IST_DATE = (col) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`;
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;

const idParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid id');
  return id;
};
const out = (ride) => rides.present(ride, 'admin');

/* --------------------------------------------------------------- dashboard */

router.get('/dashboard', async (_req, res) => {
  const { rows } = await db.query(`
    SELECT
      (SELECT COUNT(*) FROM rides WHERE status = 'requested') AS waiting,
      (SELECT COUNT(*) FROM rides WHERE status IN ('assigned','arrived','started')) AS on_trip,
      (SELECT COUNT(*) FROM rides WHERE status = 'scheduled') AS scheduled,
      (SELECT COUNT(*) FROM rides WHERE status = 'completed' AND ${IST_DATE('completed_at')} = ${TODAY}) AS completed_today,
      (SELECT COALESCE(SUM(fare_final), 0) FROM rides WHERE status = 'completed' AND ${IST_DATE('completed_at')} = ${TODAY}) AS revenue_today,
      (SELECT COUNT(*) FROM drivers WHERE status = 'online') AS drivers_online,
      (SELECT COUNT(*) FROM drivers WHERE status = 'busy') AS drivers_busy`);
  res.json(camelize(rows[0]));
});

/* ------------------------------------------------------------------- rides */

// Fare preview for the phone-booking form.
router.post('/estimate', async (req, res) => {
  const b = S.estimate.parse(req.body);
  const q = await fare.quote({ ...b, when: b.scheduledAt ? new Date(b.scheduledAt) : new Date() });
  res.json({ distanceKm: q.route.distanceKm, durationMin: q.route.durationMin, routeSource: q.route.source, options: q.options });
});

router.get('/rides', async (req, res) => {
  const q = S.z
    .object({
      status: S.z.string().optional(),
      from: S.z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: S.z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      q: S.z.string().trim().max(60).optional(),
      limit: S.z.coerce.number().int().min(1).max(500).default(100),
    })
    .parse(req.query);
  const where = [];
  const p = [];
  if (q.status) {
    p.push(q.status.split(','));
    where.push(`r.status = ANY($${p.length})`);
  }
  if (q.from) {
    p.push(q.from);
    where.push(`${IST_DATE('r.created_at')} >= $${p.length}::date`);
  }
  if (q.to) {
    p.push(q.to);
    where.push(`${IST_DATE('r.created_at')} <= $${p.length}::date`);
  }
  if (q.q) {
    p.push(`%${q.q}%`);
    const like = p.length;
    p.push(q.q.replace(/\D/g, '') || '-1');
    where.push(`(r.customer_phone LIKE $${like} OR r.customer_name ILIKE $${like} OR CAST(r.id AS TEXT) = $${p.length})`);
  }
  p.push(q.limit);
  const sql = `${rides.SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.created_at DESC LIMIT $${p.length}`;
  const { rows } = await db.query(sql, p);
  res.json(rows.map(out));
});

// Booking taken over the phone.
router.post('/rides', async (req, res) => {
  const b = S.phoneBooking.parse(req.body);
  const customer = await rides.findOrCreateCustomer(b.customerPhone, b.customerName);
  const ride = await rides.createRide({
    ...b,
    source: 'phone',
    customer: { id: customer.id, name: b.customerName || customer.name || 'Customer', phone: b.customerPhone },
  });
  res.status(201).json(out(ride));
});

router.post('/rides/:id/assign', async (req, res) => {
  const { driverId } = S.z.object({ driverId: S.z.number().int().positive() }).parse(req.body);
  res.json(out(await rides.assignDriver(idParam(req), driverId)));
});

router.post('/rides/:id/cancel', async (req, res) => {
  const { reason } = S.z.object({ reason: S.z.string().trim().max(200).optional() }).parse(req.body || {});
  res.json(out(await rides.cancelRide(idParam(req), req.user, reason)));
});

// Fix up a finished ride: final fare, payment status, notes.
router.patch('/rides/:id', async (req, res) => {
  const b = S.z
    .object({ fareFinal: S.z.number().min(0).max(1000000), paymentStatus: S.z.enum(['pending', 'paid']), notes: S.z.string().max(500) })
    .partial()
    .parse(req.body);
  const { rows } = await db.query(
    `UPDATE rides SET fare_final = COALESCE($2, fare_final), payment_status = COALESCE($3, payment_status),
       notes = COALESCE($4, notes) WHERE id = $1 RETURNING id`,
    [idParam(req), b.fareFinal ?? null, b.paymentStatus ?? null, b.notes ?? null]
  );
  if (!rows[0]) throw new HttpError(404, 'Ride not found');
  const ride = await rides.getRide(rows[0].id);
  rides.broadcast(ride);
  res.json(out(ride));
});

/* ----------------------------------------------------------------- drivers */

const DRIVER_SELECT = `
  SELECT u.id, u.name, u.phone, u.is_active, d.vehicle_type, d.vehicle_number, d.vehicle_model, d.seats,
         d.licence_no, d.licence_expiry, d.rc_expiry, d.insurance_expiry, d.approved, d.status, d.lat, d.lng, d.last_seen,
         d.approved_at,
         COALESCE((SELECT array_agg(kind) FROM driver_documents x WHERE x.driver_id = u.id), '{}') AS documents,
         CASE WHEN d.rating_count > 0 THEN ROUND(d.rating_sum::numeric / d.rating_count, 1) END AS rating,
         (SELECT COUNT(*) FROM rides r WHERE r.driver_id = u.id AND r.status = 'completed'
            AND ${IST_DATE('r.completed_at')} = ${TODAY}) AS trips_today,
         (SELECT COUNT(*) FROM driver_events e WHERE e.driver_id = u.id AND e.action = 'cancelled_ride'
            AND ${IST_DATE('e.at')} = ${TODAY}) AS cancels_today
  FROM drivers d JOIN users u ON u.id = d.user_id`;

const DOC_KINDS = ['photo', 'licence', 'rc', 'insurance'];
const DOC_LABEL = { photo: 'driver photo', licence: 'licence', rc: 'RC book', insurance: 'insurance' };
const logDriver = (c, driverId, adminId, action, note) =>
  c.query('INSERT INTO driver_events (driver_id, admin_id, action, note) VALUES ($1,$2,$3,$4)', [driverId, adminId, action, note ?? null]);

// Returns why this driver cannot be approved yet, or null when every check passes.
async function approvalProblem(c, id) {
  const d = (await c.query(
    `SELECT licence_no, licence_expiry::text AS licence_expiry, rc_expiry::text AS rc_expiry,
            insurance_expiry::text AS insurance_expiry, ${TODAY}::text AS today,
            COALESCE((SELECT array_agg(kind) FROM driver_documents x WHERE x.driver_id = d.user_id), '{}') AS docs
     FROM drivers d WHERE user_id = $1`, [id])).rows[0];
  if (!d) throw new HttpError(404, 'Driver not found');
  const missing = DOC_KINDS.filter((k) => !d.docs.includes(k)).map((k) => DOC_LABEL[k]);
  if (missing.length) return `Upload the ${missing.join(', ')} first`;
  if (!d.licence_no) return 'Enter the licence number first';
  for (const [field, label] of [['licence_expiry', 'Licence'], ['rc_expiry', 'RC'], ['insurance_expiry', 'Insurance']]) {
    if (!d[field]) return `Enter the ${label} expiry date first`;
    if (d[field] < d.today) return `${label} has expired. Update it after the driver renews.`; // YYYY-MM-DD compares as text
  }
  return null;
}

router.get('/drivers', async (_req, res) => {
  const { rows } = await db.query(`${DRIVER_SELECT} ORDER BY (d.status = 'offline'), u.name`);
  res.json(camelize(rows));
});

router.post('/drivers', async (req, res) => {
  const b = S.newDriver.parse(req.body);
  const id = await db.tx(async (c) => {
    const existing = (await c.query('SELECT id, role FROM users WHERE phone = $1', [b.phone])).rows[0];
    if (existing && existing.role !== 'customer') throw new HttpError(409, 'This phone number is already registered as a driver or admin');
    const user = existing
      ? (await c.query(`UPDATE users SET role = 'driver', name = $2 WHERE id = $1 RETURNING id`, [existing.id, b.name])).rows[0]
      : (await c.query(`INSERT INTO users (phone, name, role) VALUES ($1, $2, 'driver') RETURNING id`, [b.phone, b.name])).rows[0];
    await c.query(
      `INSERT INTO drivers (user_id, vehicle_type, vehicle_number, vehicle_model, seats, licence_no, licence_expiry, rc_expiry, insurance_expiry)
       VALUES ($1,$2,$3,$4,COALESCE($5, 4),$6,$7,$8,$9)`,
      [user.id, b.vehicleType, b.vehicleNumber.toUpperCase(), b.vehicleModel ?? null, b.seats ?? null,
       b.licenceNo ?? null, b.licenceExpiry ?? null, b.rcExpiry ?? null, b.insuranceExpiry ?? null]
    );
    await logDriver(c, user.id, req.user.id, 'added');
    return user.id;
  });
  const { rows } = await db.query(`${DRIVER_SELECT} WHERE u.id = $1`, [id]);
  res.status(201).json(camelize(rows[0]));
});

router.patch('/drivers/:id', async (req, res) => {
  const id = idParam(req);
  const b = S.patchDriver.parse(req.body);
  const cols = {
    vehicleType: 'vehicle_type', vehicleNumber: 'vehicle_number', vehicleModel: 'vehicle_model', seats: 'seats',
    licenceNo: 'licence_no', licenceExpiry: 'licence_expiry', rcExpiry: 'rc_expiry', insuranceExpiry: 'insurance_expiry', approved: 'approved',
  };
  const sets = [];
  const p = [id];
  for (const [key, col] of Object.entries(cols)) {
    if (b[key] !== undefined) {
      p.push(key === 'vehicleNumber' ? b[key].toUpperCase() : b[key]);
      sets.push(`${col} = $${p.length}`);
    }
  }
  if (b.approved === false) sets.push(`status = CASE WHEN status = 'busy' THEN status ELSE 'offline' END`);
  if (b.approved === true) {
    p.push(req.user.id);
    sets.push('approved_at = now()', `approved_by = $${p.length}`);
  }
  await db.tx(async (c) => {
    if (b.name) await c.query(`UPDATE users SET name = $2 WHERE id = $1 AND role = 'driver'`, [id, b.name]);
    if (sets.length) {
      const r = await c.query(`UPDATE drivers SET ${sets.join(', ')} WHERE user_id = $1`, p);
      if (!r.rowCount) throw new HttpError(404, 'Driver not found');
    }
    // Checked after the update, so one request can fix an expiry date and approve; a failure rolls everything back.
    if (b.approved === true) {
      const problem = await approvalProblem(c, id);
      if (problem) throw new HttpError(409, problem);
    }
    if (b.approved !== undefined) await logDriver(c, id, req.user.id, b.approved ? 'approved' : 'suspended');
  });
  const { rows } = await db.query(`${DRIVER_SELECT} WHERE u.id = $1`, [id]);
  if (!rows[0]) throw new HttpError(404, 'Driver not found');
  rt.toAdmins('driver:status', { driverId: id, status: rows[0].status });
  res.json(camelize(rows[0]));
});

// Documents are sent as the raw file (image/jpeg, image/png or application/pdf), up to 3 MB.
const FILE_TYPES = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  'application/pdf': (b) => b.subarray(0, 4).toString('latin1') === '%PDF',
};
const docKind = (req) => {
  if (!DOC_KINDS.includes(req.params.kind)) throw new HttpError(400, `Document must be one of: ${DOC_KINDS.join(', ')}`);
  return req.params.kind;
};

router.put('/drivers/:id/documents/:kind', express.raw({ type: Object.keys(FILE_TYPES), limit: '3mb' }), async (req, res) => {
  const id = idParam(req);
  const kind = docKind(req);
  const mime = (req.headers['content-type'] || '').split(';')[0].trim();
  const body = req.body;
  if (!FILE_TYPES[mime] || !Buffer.isBuffer(body) || !body.length) throw new HttpError(400, 'Send a JPG, PNG or PDF file');
  if (!FILE_TYPES[mime](body)) throw new HttpError(400, 'The file content does not match its type');
  await db.tx(async (c) => {
    const d = await c.query('SELECT 1 FROM drivers WHERE user_id = $1', [id]);
    if (!d.rowCount) throw new HttpError(404, 'Driver not found');
    await c.query(
      `INSERT INTO driver_documents (driver_id, kind, mime, data, uploaded_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (driver_id, kind) DO UPDATE SET mime = $3, data = $4, uploaded_by = $5, uploaded_at = now()`,
      [id, kind, mime, body, req.user.id]
    );
    await logDriver(c, id, req.user.id, 'document', kind);
  });
  res.json({ ok: true });
});

router.get('/drivers/:id/documents/:kind', async (req, res) => {
  const { rows } = await db.query('SELECT mime, data FROM driver_documents WHERE driver_id = $1 AND kind = $2', [idParam(req), docKind(req)]);
  if (!rows[0]) throw new HttpError(404, 'Not uploaded yet');
  res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, no-store' }).send(rows[0].data);
});

router.get('/drivers/:id/events', async (req, res) => {
  const { rows } = await db.query(
    `SELECT e.action, e.note, e.at, a.name AS admin_name FROM driver_events e
     LEFT JOIN users a ON a.id = e.admin_id WHERE e.driver_id = $1 ORDER BY e.at DESC LIMIT 50`,
    [idParam(req)]
  );
  res.json(camelize(rows));
});

/* --------------------------------------------------------------- customers */

router.get('/customers', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 40);
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.phone, u.created_at,
            COUNT(r.id) FILTER (WHERE r.status = 'completed') AS trips,
            COALESCE(SUM(r.fare_final) FILTER (WHERE r.status = 'completed'), 0) AS spent,
            MAX(r.created_at) AS last_ride
     FROM users u LEFT JOIN rides r ON r.customer_id = u.id
     WHERE u.role = 'customer' AND ($1 = '' OR u.phone LIKE '%' || $1 || '%' OR u.name ILIKE '%' || $1 || '%')
     GROUP BY u.id ORDER BY MAX(r.created_at) DESC NULLS LAST, u.created_at DESC LIMIT 50`,
    [q]
  );
  res.json(camelize(rows));
});

/* ------------------------------------------------------------------- fares */

router.get('/fares', async (_req, res) => res.json(camelize(await fare.getRules({ includeInactive: true }))));

router.put('/fares/:type', async (req, res) => {
  const type = String(req.params.type).toLowerCase();
  if (!/^[a-z0-9_-]{2,30}$/.test(type)) throw new HttpError(400, 'Vehicle type must be letters, numbers or dashes');
  const b = S.fareRule.parse(req.body);
  await db.query(
    `INSERT INTO fare_rules (vehicle_type, label, seats, base_fare, base_km, per_km, per_min, min_fare, night_percent,
       waiting_per_min, outstation_per_km, outstation_min_km_day, driver_allowance_day, active, sort_order)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
       COALESCE((SELECT MAX(sort_order) + 1 FROM fare_rules), 1))
     ON CONFLICT (vehicle_type) DO UPDATE SET label=$2, seats=$3, base_fare=$4, base_km=$5, per_km=$6, per_min=$7,
       min_fare=$8, night_percent=$9, waiting_per_min=$10, outstation_per_km=$11, outstation_min_km_day=$12,
       driver_allowance_day=$13, active=$14`,
    [type, b.label, b.seats, b.baseFare, b.baseKm, b.perKm, b.perMin, b.minFare, b.nightPercent,
     b.waitingPerMin, b.outstationPerKm, b.outstationMinKmDay, b.driverAllowanceDay, b.active]
  );
  res.json(camelize(await fare.getRules({ includeInactive: true })));
});

/* ----------------------------------------------------------------- reports */

router.get('/reports', async (req, res) => {
  const q = S.z
    .object({
      from: S.z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: S.z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    })
    .parse(req.query);
  const from = q.from || null;
  const to = q.to || null;
  const range = `${IST_DATE('completed_at')} >= COALESCE($1::date, ${TODAY} - 29) AND ${IST_DATE('completed_at')} <= COALESCE($2::date, ${TODAY})`;

  const daily = await db.query(
    `SELECT ${IST_DATE('completed_at')}::text AS day, COUNT(*) AS trips, COALESCE(SUM(fare_final), 0) AS revenue,
            COALESCE(SUM(commission), 0) AS commission
     FROM rides WHERE status = 'completed' AND ${range} GROUP BY 1 ORDER BY 1 DESC`,
    [from, to]
  );
  const drivers = await db.query(
    `SELECT u.id AS driver_id, u.name, d.vehicle_number, COUNT(*) AS trips, COALESCE(SUM(r.fare_final), 0) AS revenue,
            COALESCE(SUM(r.commission), 0) AS commission,
            COALESCE(SUM(r.fare_final) FILTER (WHERE r.payment_method = 'cash'), 0) AS cash_collected
     FROM rides r JOIN users u ON u.id = r.driver_id JOIN drivers d ON d.user_id = u.id
     WHERE r.status = 'completed' AND ${range.replaceAll('completed_at', 'r.completed_at')}
     GROUP BY u.id, u.name, d.vehicle_number ORDER BY revenue DESC`,
    [from, to]
  );
  res.json({ daily: camelize(daily.rows), drivers: camelize(drivers.rows) });
});

module.exports = router;
