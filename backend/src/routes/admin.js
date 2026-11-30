const express = require('express');
const db = require('../db');
const rt = require('../realtime');
const { requireAuth } = require('../auth');
const { HttpError, camelize } = require('../utils');
const fare = require('../services/fare');
const rides = require('../services/rides');
const S = require('./schemas');
const bcrypt = require('bcryptjs');
const { rawFile, uploadedFile } = require('./uploads');

const router = express.Router();

// Two office roles share these routes, each with its own job:
//   admin      (the manager)    approves drivers, keeps the vehicles, fares and reports, manages dispatchers
//   dispatcher                  takes phone bookings, assigns and cancels rides, fixes up finished trips
// Both may look at the day: the dashboard, the rides, the drivers and the customers. Nothing here is
// decided by the screens: the server refuses anything outside the caller's role.
const asAdmin = requireAuth('admin');
const asDispatcher = requireAuth('dispatcher');
const asStaff = requireAuth('admin', 'dispatcher');

const IST_DATE = (col) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`;
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;

const idParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid id');
  return id;
};
const out = (ride) => rides.present(ride, 'admin');

/* --------------------------------------------------------------- dashboard */

router.get('/dashboard', asStaff, async (_req, res) => {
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
router.post('/estimate', asDispatcher, async (req, res) => {
  const b = S.estimate.parse(req.body);
  const q = await fare.quote({ ...b, when: b.scheduledAt ? new Date(b.scheduledAt) : new Date() });
  res.json({ distanceKm: q.route.distanceKm, durationMin: q.route.durationMin, routeSource: q.route.source, options: q.options });
});

router.get('/rides', asStaff, async (req, res) => {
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
router.post('/rides', asDispatcher, async (req, res) => {
  const b = S.phoneBooking.parse(req.body);
  const customer = await rides.findOrCreateCustomer(b.customerPhone, b.customerName);
  const ride = await rides.createRide({
    ...b,
    source: 'phone',
    customer: { id: customer.id, name: b.customerName || customer.name || 'Customer', phone: b.customerPhone },
  });
  res.status(201).json(out(ride));
});

router.post('/rides/:id/assign', asDispatcher, async (req, res) => {
  const { driverId } = S.z.object({ driverId: S.z.number().int().positive() }).parse(req.body);
  res.json(out(await rides.assignDriver(idParam(req), driverId)));
});

router.post('/rides/:id/cancel', asDispatcher, async (req, res) => {
  const { reason } = S.z.object({ reason: S.z.string().trim().max(200).optional() }).parse(req.body || {});
  res.json(out(await rides.cancelRide(idParam(req), req.user, reason)));
});

// Fix up a finished ride: final fare, payment status, notes.
router.patch('/rides/:id', asDispatcher, async (req, res) => {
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

/* --------------------------------------------------------- vehicles & drivers */

// Vehicles belong to the company and only an admin can add them. A driver account can only be created
// with, and approved while holding, a free active vehicle (one driver per vehicle).

const VEHICLE_DOC_KINDS = ['rc', 'insurance'];
const VEHICLE_DOC_LABEL = { rc: 'RC book', insurance: 'insurance' };
const DOC_KINDS = ['photo', 'licence'];
const DOC_LABEL = { photo: 'driver photo', licence: 'licence' };

const VEHICLE_SELECT = `
  SELECT v.id, v.vehicle_type, v.vehicle_number, v.vehicle_model, v.seats, v.rc_expiry, v.insurance_expiry,
         v.active, v.created_at, d.user_id AS driver_id, u.name AS driver_name, u.phone AS driver_phone,
         COALESCE((SELECT array_agg(kind) FROM vehicle_documents x WHERE x.vehicle_id = v.id), '{}') AS documents
  FROM vehicles v
  LEFT JOIN drivers d ON d.vehicle_id = v.id
  LEFT JOIN users u ON u.id = d.user_id`;

const DRIVER_SELECT = `
  SELECT u.id, u.name, u.phone, u.is_active, d.vehicle_id, d.vehicle_type, d.vehicle_number, d.vehicle_model, d.seats,
         d.licence_no, d.licence_expiry, d.rc_expiry, d.insurance_expiry, d.approved, d.status, d.lat, d.lng, d.last_seen,
         d.approved_at, d.rejected_at, d.reject_reason, d.submitted_at,
         CASE WHEN d.approved THEN 'approved' WHEN d.rejected_at IS NOT NULL THEN 'rejected'
              WHEN d.approved_at IS NOT NULL THEN 'suspended' ELSE 'pending' END AS review_status,
         COALESCE((SELECT array_agg(kind) FROM driver_documents x WHERE x.driver_id = u.id AND x.kind IN ('photo','licence')), '{}')
           || COALESCE((SELECT array_agg(kind) FROM vehicle_documents x WHERE x.vehicle_id = d.vehicle_id), '{}') AS documents,
         CASE WHEN d.rating_count > 0 THEN ROUND(d.rating_sum::numeric / d.rating_count, 1) END AS rating,
         (SELECT COUNT(*) FROM rides r WHERE r.driver_id = u.id AND r.status = 'completed'
            AND ${IST_DATE('r.completed_at')} = ${TODAY}) AS trips_today,
         (SELECT COUNT(*) FROM driver_events e WHERE e.driver_id = u.id AND e.action = 'cancelled_ride'
            AND ${IST_DATE('e.at')} = ${TODAY}) AS cancels_today
  FROM drivers d JOIN users u ON u.id = d.user_id`;

const logDriver = (c, driverId, adminId, action, note) =>
  c.query('INSERT INTO driver_events (driver_id, admin_id, action, note) VALUES ($1,$2,$3,$4)', [driverId, adminId, action, note ?? null]);

const isUniqueViolation = (e) => e && e.code === '23505';

// Copies the vehicle's details onto its driver's row, which dispatch and ride queries read directly.
const mirrorVehicle = (c, vehicleId) =>
  c.query(
    `UPDATE drivers d SET vehicle_type = v.vehicle_type, vehicle_number = v.vehicle_number, vehicle_model = v.vehicle_model,
            seats = v.seats, rc_expiry = v.rc_expiry, insurance_expiry = v.insurance_expiry
     FROM vehicles v WHERE v.id = $1 AND d.vehicle_id = v.id`,
    [vehicleId]
  );

// Locks the vehicle and checks that this driver may take it. Returns the vehicle row.
async function lockFreeVehicle(c, vehicleId, forDriverId) {
  const v = (await c.query('SELECT * FROM vehicles WHERE id = $1 FOR UPDATE', [vehicleId])).rows[0];
  if (!v) throw new HttpError(404, 'Vehicle not found');
  if (!v.active) throw new HttpError(409, 'This vehicle is not active');
  const holder = (
    await c.query(
      `SELECT d.user_id, u.name FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.vehicle_id = $1 AND d.user_id <> $2`,
      [vehicleId, forDriverId ?? 0]
    )
  ).rows[0];
  if (holder) throw new HttpError(409, `This vehicle is already allocated to ${holder.name}`);
  return v;
}

const kindParam = (req, kinds, what) => {
  if (!kinds.includes(req.params.kind)) throw new HttpError(400, `${what} document must be one of: ${kinds.join(', ')}`);
  return req.params.kind;
};

/* vehicles */

router.get('/vehicles', asAdmin, async (req, res) => {
  const free = req.query.free === '1' || req.query.free === 'true';
  const { rows } = await db.query(`${VEHICLE_SELECT} ${free ? 'WHERE v.active AND d.user_id IS NULL' : ''} ORDER BY v.vehicle_number`);
  res.json(camelize(rows));
});

router.post('/vehicles', asAdmin, async (req, res) => {
  const b = S.newVehicle.parse(req.body);
  const known = await db.query('SELECT 1 FROM fare_rules WHERE vehicle_type = $1', [b.vehicleType]);
  if (!known.rowCount) throw new HttpError(400, 'Choose a vehicle type that has a fare rule');
  let id;
  try {
    const r = await db.query(
      `INSERT INTO vehicles (vehicle_type, vehicle_number, vehicle_model, seats, rc_expiry, insurance_expiry, created_by)
       VALUES ($1,$2,$3,COALESCE($4, 4),$5,$6,$7) RETURNING id`,
      [b.vehicleType, b.vehicleNumber.toUpperCase(), b.vehicleModel ?? null, b.seats ?? null, b.rcExpiry ?? null, b.insuranceExpiry ?? null, req.user.id]
    );
    id = r.rows[0].id;
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'A vehicle with this number already exists');
    throw e;
  }
  const { rows } = await db.query(`${VEHICLE_SELECT} WHERE v.id = $1`, [id]);
  res.status(201).json(camelize(rows[0]));
});

router.patch('/vehicles/:id', asAdmin, async (req, res) => {
  const id = idParam(req);
  const b = S.patchVehicle.parse(req.body);
  const cols = {
    vehicleType: 'vehicle_type', vehicleNumber: 'vehicle_number', vehicleModel: 'vehicle_model', seats: 'seats',
    rcExpiry: 'rc_expiry', insuranceExpiry: 'insurance_expiry', active: 'active',
  };
  const sets = [];
  const p = [id];
  for (const [key, col] of Object.entries(cols)) {
    if (b[key] !== undefined) {
      p.push(key === 'vehicleNumber' ? b[key].toUpperCase() : b[key]);
      sets.push(`${col} = $${p.length}`);
    }
  }
  if (!sets.length) throw new HttpError(400, 'Nothing to change');
  try {
    await db.tx(async (c) => {
      if (b.vehicleType) {
        const known = await c.query('SELECT 1 FROM fare_rules WHERE vehicle_type = $1', [b.vehicleType]);
        if (!known.rowCount) throw new HttpError(400, 'Choose a vehicle type that has a fare rule');
      }
      if (b.active === false) {
        const held = await c.query(`SELECT 1 FROM drivers WHERE vehicle_id = $1`, [id]);
        if (held.rowCount) throw new HttpError(409, 'A driver is using this vehicle. Move the driver to another vehicle first.');
      }
      const r = await c.query(`UPDATE vehicles SET ${sets.join(', ')} WHERE id = $1`, p);
      if (!r.rowCount) throw new HttpError(404, 'Vehicle not found');
      await mirrorVehicle(c, id);
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'A vehicle with this number already exists');
    throw e;
  }
  const { rows } = await db.query(`${VEHICLE_SELECT} WHERE v.id = $1`, [id]);
  const driverId = rows[0].driver_id;
  if (driverId) rt.toAdmins('driver:status', { driverId, status: null });
  res.json(camelize(rows[0]));
});

router.put('/vehicles/:id/documents/:kind', asAdmin, rawFile, async (req, res) => {
  const id = idParam(req);
  const kind = kindParam(req, VEHICLE_DOC_KINDS, 'Vehicle');
  const { mime, body } = uploadedFile(req);
  const v = await db.query('SELECT 1 FROM vehicles WHERE id = $1', [id]);
  if (!v.rowCount) throw new HttpError(404, 'Vehicle not found');
  await db.query(
    `INSERT INTO vehicle_documents (vehicle_id, kind, mime, data, uploaded_by) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (vehicle_id, kind) DO UPDATE SET mime = $3, data = $4, uploaded_by = $5, uploaded_at = now()`,
    [id, kind, mime, body, req.user.id]
  );
  res.json({ ok: true });
});

router.get('/vehicles/:id/documents/:kind', asAdmin, async (req, res) => {
  const { rows } = await db.query('SELECT mime, data FROM vehicle_documents WHERE vehicle_id = $1 AND kind = $2', [
    idParam(req),
    kindParam(req, VEHICLE_DOC_KINDS, 'Vehicle'),
  ]);
  if (!rows[0]) throw new HttpError(404, 'Not uploaded yet');
  res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, no-store' }).send(rows[0].data);
});

/* drivers */

// Returns why this driver cannot be approved yet, or null when every check passes.
async function approvalProblem(c, id) {
  const d = (
    await c.query(
      `SELECT d.licence_no, d.licence_expiry::text AS licence_expiry, d.vehicle_id, v.active AS vehicle_active,
              v.rc_expiry::text AS rc_expiry, v.insurance_expiry::text AS insurance_expiry, ${TODAY}::text AS today,
              COALESCE((SELECT array_agg(kind) FROM driver_documents x WHERE x.driver_id = d.user_id), '{}') AS docs,
              COALESCE((SELECT array_agg(kind) FROM vehicle_documents x WHERE x.vehicle_id = d.vehicle_id), '{}') AS vdocs
       FROM drivers d LEFT JOIN vehicles v ON v.id = d.vehicle_id WHERE d.user_id = $1`,
      [id]
    )
  ).rows[0];
  if (!d) throw new HttpError(404, 'Driver not found');
  if (!d.vehicle_id) return 'Allocate a vehicle to this driver first';
  if (!d.vehicle_active) return 'The allocated vehicle is not active. Allocate another vehicle.';
  const missing = [
    ...DOC_KINDS.filter((k) => !d.docs.includes(k)).map((k) => DOC_LABEL[k]),
    ...VEHICLE_DOC_KINDS.filter((k) => !d.vdocs.includes(k)).map((k) => VEHICLE_DOC_LABEL[k]),
  ];
  if (missing.length) return `Upload the ${missing.join(', ')} first`;
  if (!d.licence_no) return 'Enter the licence number first';
  for (const [field, label] of [['licence_expiry', 'Licence'], ['rc_expiry', 'RC'], ['insurance_expiry', 'Insurance']]) {
    if (!d[field]) return `Enter the ${label} expiry date first`;
    if (d[field] < d.today) return `${label} has expired. Update it after it is renewed.`; // YYYY-MM-DD compares as text
  }
  return null;
}

router.get('/drivers', asStaff, async (_req, res) => {
  const { rows } = await db.query(`${DRIVER_SELECT} ORDER BY (d.status = 'offline'), u.name`);
  res.json(camelize(rows));
});

router.post('/drivers', asAdmin, async (req, res) => {
  const b = S.newDriver.parse(req.body);
  let id;
  try {
    id = await db.tx(async (c) => {
      const v = await lockFreeVehicle(c, b.vehicleId, null);
      const existing = (await c.query('SELECT id, role FROM users WHERE phone = $1', [b.phone])).rows[0];
      if (existing && existing.role !== 'customer') throw new HttpError(409, 'This phone number is already registered as a driver or admin');
      const user = existing
        ? (await c.query(`UPDATE users SET role = 'driver', name = $2 WHERE id = $1 RETURNING id`, [existing.id, b.name])).rows[0]
        : (await c.query(`INSERT INTO users (phone, name, role) VALUES ($1, $2, 'driver') RETURNING id`, [b.phone, b.name])).rows[0];
      await c.query(
        `INSERT INTO drivers (user_id, vehicle_id, vehicle_type, vehicle_number, vehicle_model, seats, licence_no, licence_expiry,
                              rc_expiry, insurance_expiry)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [user.id, v.id, v.vehicle_type, v.vehicle_number, v.vehicle_model, v.seats, b.licenceNo ?? null, b.licenceExpiry ?? null,
         v.rc_expiry, v.insurance_expiry]
      );
      await logDriver(c, user.id, req.user.id, 'added', v.vehicle_number);
      return user.id;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'This vehicle is already allocated to another driver');
    throw e;
  }
  const { rows } = await db.query(`${DRIVER_SELECT} WHERE u.id = $1`, [id]);
  res.status(201).json(camelize(rows[0]));
});

router.patch('/drivers/:id', asAdmin, async (req, res) => {
  const id = idParam(req);
  const b = S.patchDriver.parse(req.body);
  const cols = { licenceNo: 'licence_no', licenceExpiry: 'licence_expiry', approved: 'approved' };
  const sets = [];
  const p = [id];
  for (const [key, col] of Object.entries(cols)) {
    if (b[key] !== undefined) {
      p.push(b[key]);
      sets.push(`${col} = $${p.length}`);
    }
  }
  if (b.approved === false) sets.push(`status = CASE WHEN status = 'busy' THEN status ELSE 'offline' END`);
  if (b.approved === true) {
    p.push(req.user.id);
    sets.push('approved_at = now()', `approved_by = $${p.length}`, 'rejected_at = NULL', 'reject_reason = NULL');
  }
  try {
    await db.tx(async (c) => {
      const cur = (await c.query('SELECT vehicle_id, status, approved, approved_at FROM drivers WHERE user_id = $1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw new HttpError(404, 'Driver not found');
      if (b.name) await c.query(`UPDATE users SET name = $2 WHERE id = $1 AND role = 'driver'`, [id, b.name]);

      // The first review: turn a new driver down. Someone who was approved before is suspended instead.
      if (b.rejected === true) {
        if (cur.approved || cur.approved_at) throw new HttpError(409, 'This driver was approved before. Use Suspend instead of Reject.');
        await c.query(
          `UPDATE drivers SET rejected_at = now(), reject_reason = $2, approved = FALSE, status = 'offline' WHERE user_id = $1`,
          [id, b.rejectReason || null]
        );
        await logDriver(c, id, req.user.id, 'rejected', b.rejectReason);
      }

      // Moving the driver to another company vehicle.
      let vehicleChanged = false;
      if (b.vehicleId !== undefined && b.vehicleId !== cur.vehicle_id) {
        if (cur.status === 'busy') throw new HttpError(409, 'The driver is on a trip. Change the vehicle after it ends.');
        const v = await lockFreeVehicle(c, b.vehicleId, id);
        await c.query(`UPDATE drivers SET vehicle_id = NULL WHERE user_id = $1`, [id]); // frees the old vehicle first
        await c.query(`UPDATE drivers SET vehicle_id = $2 WHERE user_id = $1`, [id, v.id]);
        await mirrorVehicle(c, v.id);
        await logDriver(c, id, req.user.id, 'vehicle', v.vehicle_number);
        vehicleChanged = true;
      }
      if (sets.length) await c.query(`UPDATE drivers SET ${sets.join(', ')} WHERE user_id = $1`, p);

      // Checked after the update, so one request can fix an expiry date and approve; a failure rolls everything back.
      if (b.approved === true) {
        const problem = await approvalProblem(c, id);
        if (problem) throw new HttpError(409, problem);
      }
      // An approved driver who is moved to a vehicle that is not ready must be approved again.
      if (vehicleChanged && cur.approved && b.approved !== true) {
        const problem = await approvalProblem(c, id);
        if (problem) {
          await c.query(`UPDATE drivers SET approved = FALSE, status = 'offline' WHERE user_id = $1`, [id]);
          await logDriver(c, id, req.user.id, 'suspended', `New vehicle not ready: ${problem}`);
        }
      }
      if (b.approved !== undefined) await logDriver(c, id, req.user.id, b.approved ? 'approved' : 'suspended');
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'This vehicle is already allocated to another driver');
    throw e;
  }
  const { rows } = await db.query(`${DRIVER_SELECT} WHERE u.id = $1`, [id]);
  if (!rows[0]) throw new HttpError(404, 'Driver not found');
  rt.toAdmins('driver:status', { driverId: id, status: rows[0].status });
  res.json(camelize(rows[0]));
});

// Driver documents (photo, licence). RC and insurance belong to the vehicle: see /vehicles/:id/documents.
router.put('/drivers/:id/documents/:kind', asAdmin, rawFile, async (req, res) => {
  const id = idParam(req);
  const kind = kindParam(req, DOC_KINDS, 'Driver');
  const { mime, body } = uploadedFile(req);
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

router.get('/drivers/:id/documents/:kind', asAdmin, async (req, res) => {
  const { rows } = await db.query('SELECT mime, data FROM driver_documents WHERE driver_id = $1 AND kind = $2', [
    idParam(req),
    kindParam(req, DOC_KINDS, 'Driver'),
  ]);
  if (!rows[0]) throw new HttpError(404, 'Not uploaded yet');
  res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, no-store' }).send(rows[0].data);
});

router.get('/drivers/:id/events', asAdmin, async (req, res) => {
  const { rows } = await db.query(
    `SELECT e.action, e.note, e.at, a.name AS admin_name FROM driver_events e
     LEFT JOIN users a ON a.id = e.admin_id WHERE e.driver_id = $1 ORDER BY e.at DESC LIMIT 50`,
    [idParam(req)]
  );
  res.json(camelize(rows));
});

/* --------------------------------------------------------------- customers */

router.get('/customers', asStaff, async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 40);
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.phone, u.created_at,
            COUNT(r.id) FILTER (WHERE r.status = 'completed') AS trips,
            COALESCE(SUM(r.fare_final) FILTER (WHERE r.status = 'completed'), 0) AS spent,
            MAX(r.created_at) AS last_ride, u.is_active,
            COALESCE(SUM(CASE WHEN r.status = 'cancelled' AND r.cancelled_by = 'customer' AND r.source = 'app'
                               AND COALESCE(r.cancelled_at, r.created_at) > now() - interval '24 hours'
                              THEN 1 END), 0)::int AS cancels_today
     FROM users u LEFT JOIN rides r ON r.customer_id = u.id
     WHERE u.role = 'customer' AND u.phone NOT LIKE 'deleted-%'
       AND ($1 = '' OR u.phone LIKE '%' || $1 || '%' OR u.name ILIKE '%' || $1 || '%')
     GROUP BY u.id ORDER BY MAX(r.created_at) DESC NULLS LAST, u.created_at DESC LIMIT 50`,
    [q]
  );
  res.json(camelize(rows));
});

// The office can switch a customer off (a prankster, abuse) and on again. A switched-off customer is signed out at once
// and cannot sign in or book; their past rides stay.
router.patch('/customers/:id', asStaff, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid id');
  const { isActive } = S.z.object({ isActive: S.z.boolean() }).parse(req.body);
  const { rows } = await db.query(
    `UPDATE users SET is_active = $2 WHERE id = $1 AND role = 'customer' AND phone NOT LIKE 'deleted-%' RETURNING id, name, phone, is_active`,
    [id, isActive]
  );
  if (!rows[0]) throw new HttpError(404, 'Customer not found');
  if (!isActive) rt.disconnectUser(id);
  res.json(camelize(rows[0]));
});

/* ------------------------------------------------------------------- fares */

router.get('/fares', asAdmin, async (_req, res) => res.json(camelize(await fare.getRules({ includeInactive: true }))));

router.put('/fares/:type', asAdmin, async (req, res) => {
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

router.get('/reports', asAdmin, async (req, res) => {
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

/* -------------------------------------------------------------- dispatchers (admin only) */

const dispatcherOut = (u) => camelize({ id: u.id, name: u.name, phone: u.phone, is_active: u.is_active, created_at: u.created_at });

router.get('/dispatchers', asAdmin, async (_req, res) => {
  const { rows } = await db.query(`SELECT id, name, phone, is_active, created_at FROM users WHERE role = 'dispatcher' ORDER BY name`);
  res.json(rows.map(dispatcherOut));
});

router.post('/dispatchers', asAdmin, async (req, res) => {
  const b = S.z
    .object({ phone: S.phone, name: S.z.string().trim().min(2).max(80), password: S.z.string().min(8, 'The password needs at least 8 characters').max(200) })
    .parse(req.body);
  const hash = await bcrypt.hash(b.password, 10);
  const taken = await db.query('SELECT role FROM users WHERE phone = $1', [b.phone]);
  if (taken.rowCount) throw new HttpError(409, 'This phone number is already used by another account');
  const { rows } = await db.query(
    `INSERT INTO users (phone, name, role, password_hash) VALUES ($1, $2, 'dispatcher', $3) RETURNING id, name, phone, is_active, created_at`,
    [b.phone, b.name, hash]
  );
  res.status(201).json(dispatcherOut(rows[0]));
});

// Switch a dispatcher off or on, rename them, or set a new password.
router.patch('/dispatchers/:id', asAdmin, async (req, res) => {
  const b = S.z
    .object({ isActive: S.z.boolean(), name: S.z.string().trim().min(2).max(80), password: S.z.string().min(8, 'The password needs at least 8 characters').max(200) })
    .partial()
    .parse(req.body);
  const hash = b.password ? await bcrypt.hash(b.password, 10) : null;
  const { rows } = await db.query(
    `UPDATE users SET is_active = COALESCE($2, is_active), name = COALESCE($3, name), password_hash = COALESCE($4, password_hash)
     WHERE id = $1 AND role = 'dispatcher' RETURNING id, name, phone, is_active, created_at`,
    [idParam(req), b.isActive ?? null, b.name ?? null, hash]
  );
  if (!rows[0]) throw new HttpError(404, 'Dispatcher not found');
  res.json(dispatcherOut(rows[0]));
});

module.exports = router;
