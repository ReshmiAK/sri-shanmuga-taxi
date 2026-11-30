// Everything that changes a ride's state lives here: booking, dispatch, assignment,
// the driver's trip steps, cancellation and rating.
const crypto = require('crypto');
const db = require('../db');
const cfg = require('../config');
const rt = require('../realtime');
const { quote, quoteFor, computeFare } = require('./fare');
const push = require('./push');
const { HttpError, haversineKm, round1, camelize } = require('../utils');

const ACTIVE = ['requested', 'assigned', 'arrived', 'started'];

const SELECT = `
  SELECT r.*, u.name AS driver_name, u.phone AS driver_phone,
         dr.vehicle_number, dr.vehicle_model, dr.lat AS driver_lat, dr.lng AS driver_lng,
         fr.label AS vehicle_label,
         CASE WHEN dr.rating_count > 0 THEN ROUND(dr.rating_sum::numeric / dr.rating_count, 1) END AS driver_rating,
         COALESCE(dr.rating_count, 0) AS driver_rating_count,
         (SELECT COUNT(*)::int FROM rides x WHERE x.driver_id = r.driver_id AND x.status = 'completed') AS driver_trips
  FROM rides r
  LEFT JOIN users u ON u.id = r.driver_id
  LEFT JOIN drivers dr ON dr.user_id = r.driver_id
  LEFT JOIN fare_rules fr ON fr.vehicle_type = r.vehicle_type`;

async function getRide(id, client = db) {
  const { rows } = await client.query(`${SELECT} WHERE r.id = $1`, [id]);
  return rows[0] || null;
}

// The trip OTP is only for the customer (and the dispatcher, who may read it out on a call).
function present(row, audience) {
  const r = { ...row };
  if (audience === 'driver') delete r.start_otp;
  if (audience !== 'admin') delete r.otp_attempts;
  if (audience === 'customer') delete r.commission;
  return camelize(r);
}

function broadcast(ride) {
  rt.toUser(ride.customer_id, 'ride:update', present(ride, 'customer'));
  if (ride.driver_id) rt.toUser(ride.driver_id, 'ride:update', present(ride, 'driver'));
  rt.toAdmins('ride:update', present(ride, 'admin'));
}

// Push notification to the customer or the driver of a ride. The live connection still does the instant update.
const notify = (userId, title, body, data = {}, kind = 'info') => push.sendToUser(userId, { title, body, data, kind });
const driverLine = (ride) => [ride.driver_name, ride.vehicle_number].filter(Boolean).join(' · ');

async function findOrCreateCustomer(phone, name) {
  const { rows } = await db.query(
    `INSERT INTO users (phone, name, role) VALUES ($1, $2, 'customer')
     ON CONFLICT (phone) DO UPDATE SET name = COALESCE(users.name, EXCLUDED.name)
     RETURNING id, name, phone, role`,
    [phone, name || null]
  );
  return rows[0];
}

/* ---------------------------------------------------------------- booking */

// Stops one person from keeping drivers busy with bookings they do not mean: too many bookings in an hour, or too many
// cancellations in a day. Only rides the customer made in the app count, and the office can still book for them.
async function assertNotAbusing(customerId) {
  const { rows } = await db.query(
    `SELECT COUNT(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS booked,
            COALESCE(SUM(CASE WHEN status = 'cancelled' AND cancelled_by = 'customer'
                               AND COALESCE(cancelled_at, created_at) > now() - interval '24 hours'
                              THEN CASE WHEN driver_id IS NOT NULL THEN 2 ELSE 1 END END), 0)::int AS cancel_points
     FROM rides WHERE customer_id = $1 AND source = 'app'`,
    [customerId]
  );
  if (rows[0].cancel_points >= cfg.customerCancelLimitPerDay) {
    throw new HttpError(429, 'You have cancelled several rides today. Please call the office to book.');
  }
  if (rows[0].booked >= cfg.customerMaxBookingsPerHour) {
    throw new HttpError(429, 'You have booked several rides in the last hour. Please try again later or call the office.');
  }
}

async function createRide(input) {
  const { customer, source = 'app', autoDispatch = true } = input;
  const tripType = input.tripType || 'local';
  const roundTrip = !!input.roundTrip;
  const days = tripType === 'outstation' ? input.days || 1 : 1;

  const when = input.scheduledAt ? new Date(input.scheduledAt) : new Date();
  if (input.scheduledAt && when.getTime() < Date.now() - 60000) {
    throw new HttpError(400, 'Pickup time is in the past');
  }
  if (source === 'app') {
    const busy = await db.query(
      `SELECT 1 FROM rides WHERE customer_id = $1 AND status = ANY($2) LIMIT 1`,
      [customer.id, ACTIVE]
    );
    if (busy.rowCount) throw new HttpError(409, 'You already have a ride in progress');
    await assertNotAbusing(customer.id);
  }

  // No vehicleType means the customer didn't pick one: dispatch to the nearest driver of any type
  // and settle on the real vehicle and its fare once one is assigned (see applyAssignedVehicle).
  // The customer is shown the cheapest active option as the estimate until then.
  let route, fare, vehicleType;
  if (input.vehicleType) {
    vehicleType = input.vehicleType;
    ({ route, fare } = await quoteFor(vehicleType, { pickup: input.pickup, drop: input.drop, tripType, roundTrip, days, when }));
  } else {
    const q = await quote({ pickup: input.pickup, drop: input.drop, tripType, roundTrip, days, when });
    if (!q.options.length) throw new HttpError(400, 'No vehicles are set up yet. Please call the office.');
    route = q.route;
    fare = Math.min(...q.options.map((o) => o.fare));
    vehicleType = 'any';
  }
  const scheduled = input.scheduledAt && when.getTime() - Date.now() > cfg.scheduleLeadMin * 60000;
  const otp = String(crypto.randomInt(1000, 10000));

  const { rows } = await db.query(
    `INSERT INTO rides (customer_id, customer_name, customer_phone, vehicle_type, trip_type, round_trip, days,
       status, source, auto_dispatch, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng,
       distance_km, duration_min, fare_estimate, payment_method, start_otp, scheduled_at, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
     RETURNING id`,
    [
      customer.id, customer.name, customer.phone, vehicleType, tripType, roundTrip, days,
      scheduled ? 'scheduled' : 'requested', source, autoDispatch,
      input.pickup.address || 'Pinned location', input.pickup.lat, input.pickup.lng,
      input.drop.address || 'Pinned location', input.drop.lat, input.drop.lng,
      route.distanceKm, route.durationMin, fare, input.paymentMethod || 'cash', otp,
      input.scheduledAt ? when : null, input.notes || null,
    ]
  );
  const id = rows[0].id;

  if (!scheduled && input.driverId) {
    try {
      await assignDriver(id, input.driverId);
    } catch (e) {
      // The booking exists; leave it in the dispatcher's queue instead of losing the call.
      broadcast(await getRide(id));
      rt.toAdmins('ride:unassigned', { rideId: id });
      throw new HttpError(e.status || 500, `Ride #${id} was booked, but the driver could not be assigned: ${e.message}`);
    }
  } else {
    broadcast(await getRide(id));
    if (!scheduled && autoDispatch) dispatch(id).catch((e) => console.error('dispatch', e.message));
    if (!scheduled && !autoDispatch) rt.toAdmins('ride:unassigned', { rideId: id });
  }
  return getRide(id);
}

/* --------------------------------------------------------------- dispatch */

// rideId -> { phase: 'priority'|'broadcast', driverIds: Set (who has it right now), tried: Set
// (everyone already offered, so they're not asked twice), timer, expiresAt, waits }.
// Lives in memory, so run one server instance. If the server restarts, recover() offers the
// waiting rides again.
//
// Two phases: the single nearest driver gets a short exclusive window first (priorityOfferTimeoutSec).
// If they don't take it, the ride opens to every other free, matching driver within range at once
// (offerTimeoutSec) — first to accept wins. Accepting is a single atomic database update guarded by
// the ride's status, so two drivers can never both win the same ride even though several can see it.
const offers = new Map();

function stopOffer(rideId) {
  const o = offers.get(rideId);
  if (o) {
    clearTimeout(o.timer);
    offers.delete(rideId);
  }
}

// True while this driver already has some other ride offered to them, priority or broadcast — so
// nobody has to choose between two rides ringing at once.
function isHeld(driverId, excludeRideId) {
  for (const [id, o] of offers) {
    if (id !== excludeRideId && o.driverIds.has(driverId)) return true;
  }
  return false;
}

// Every driver online right now for this vehicle type, within range, nearest first — regardless of
// whether another ride currently holds them. Callers filter out held drivers themselves; kept
// separate so "nobody is nearby at all" and "everyone nearby is busy on another offer" stay
// distinguishable (only the second one is worth a short retry before giving up).
async function candidatesFor(ride, tried) {
  // ride.vehicle_type is 'any' when the customer didn't pick a type: match every online driver,
  // whichever vehicle they have, instead of filtering to one type.
  const { rows } = await db.query(
    `SELECT user_id, lat, lng, vehicle_type FROM drivers
     WHERE approved AND status = 'online' AND lat IS NOT NULL
       AND last_seen > now() - interval '2 minutes'`
  );
  const pickup = { lat: ride.pickup_lat, lng: ride.pickup_lng };
  return rows
    .filter((d) => ride.vehicle_type === 'any' || d.vehicle_type === ride.vehicle_type)
    .filter((d) => !tried.has(d.user_id))
    .map((d) => ({ id: d.user_id, km: haversineKm(d, pickup) }))
    .filter((d) => d.km <= cfg.dispatchRadiusKm)
    .sort((a, b) => a.km - b.km);
}

// Two rides can be dispatched at the same instant (two customers booking seconds apart). Each needs
// a fresh "who's free" query, and picking a candidate from stale results would let both claim the
// same driver. This queue runs each pick-and-claim step one at a time, so by the time one ride reads
// the driver as free, any other ride's claim on them is already reflected in `offers`.
let dispatchQueue = Promise.resolve();
function claimExclusively(fn) {
  const run = dispatchQueue.then(fn, fn);
  dispatchQueue = run.then(() => undefined, () => undefined);
  return run;
}

// A ride booked with no chosen vehicle type is stored at the cheapest quote. Each driver is shown the fare for
// their own vehicle, which is what the ride will be repriced to if they accept (see applyAssignedVehicle).
// The ride as one driver should see it: a ride booked without a vehicle type shows the fare for that driver's vehicle.
async function rideForDriver(ride, driverId) {
  if (ride.vehicle_type !== 'any') return ride;
  const r = (await db.query(
    'SELECT fr.* FROM drivers d JOIN fare_rules fr ON fr.vehicle_type = d.vehicle_type WHERE d.user_id = $1', [driverId])).rows[0];
  if (!r) return ride;
  return { ...ride, fare_estimate: computeFare(r, {
    distanceKm: Number(ride.distance_km), tripType: ride.trip_type, roundTrip: ride.round_trip,
    days: ride.days, when: ride.scheduled_at || ride.created_at,
  }).fare };
}

async function offerTo(candidates, ride, rideId, timeoutSec) {
  let types = new Map(), rules = new Map();
  if (ride.vehicle_type === 'any' && candidates.length) {
    const ids = candidates.map((c) => c.id);
    types = new Map((await db.query('SELECT user_id, vehicle_type FROM drivers WHERE user_id = ANY($1)', [ids])).rows.map((r) => [r.user_id, r.vehicle_type]));
    rules = new Map((await db.query('SELECT * FROM fare_rules')).rows.map((r) => [r.vehicle_type, r]));
  }
  for (const c of candidates) {
    const rule = rules.get(types.get(c.id));
    const shown = rule
      ? { ...ride, fare_estimate: computeFare(rule, {
          distanceKm: Number(ride.distance_km), tripType: ride.trip_type, roundTrip: ride.round_trip,
          days: ride.days, when: ride.scheduled_at || ride.created_at,
        }).fare }
      : ride;
    rt.toUser(c.id, 'ride:offer', {
      ride: present(shown, 'driver'),
      pickupDistanceKm: round1(c.km),
      expiresInSec: timeoutSec,
    });
    push.sendToUser(c.id, {
      kind: 'offer',
      title: { en: 'New ride', ta: 'புதிய பயணம்' },
      body: {
        en: `${round1(c.km)} km away · ${ride.pickup_address} → ${ride.drop_address}`,
        ta: `${round1(c.km)} கிமீ தொலைவில் · ${ride.pickup_address} → ${ride.drop_address}`,
      },
      data: { rideId },
      ttlSec: timeoutSec,
    });
  }
}

async function dispatch(rideId, exclude = []) {
  stopOffer(rideId);
  offers.set(rideId, { phase: 'priority', driverIds: new Set(), tried: new Set(exclude), timer: null, expiresAt: 0, waits: 0 });
  await startPriority(rideId);
}

// Phase 1: the nearest free driver gets first, exclusive refusal — highest priority, as intended.
// getRide is deliberately done inside the queued step, not before it: dispatch() is called from
// createRide without being awaited, so two rides booked moments apart both start a startPriority()
// call around the same time. Whichever reaches claimExclusively() first — a plain synchronous call,
// no await before it — is the one guaranteed to run its check-and-claim step first.
async function startPriority(rideId) {
  const outcome = await claimExclusively(async () => {
    const st = offers.get(rideId);
    if (!st) return { gone: true };
    const ride = await getRide(rideId);
    if (!ride || ride.status !== 'requested') {
      offers.delete(rideId);
      return { gone: true };
    }
    const candidates = (await candidatesFor(ride, st.tried)).filter((d) => !isHeld(d.id, rideId));
    if (!candidates.length) return { broadcast: true };
    const nearest = candidates[0];
    st.phase = 'priority';
    st.driverIds = new Set([nearest.id]);
    st.tried.add(nearest.id);
    st.expiresAt = Date.now() + cfg.priorityOfferTimeoutSec * 1000;
    return { nearest, ride };
  });

  if (outcome.gone) return;
  if (outcome.broadcast) return startBroadcast(rideId); // nobody free to give priority to right now; broadcast handles the wait/retry

  const { nearest, ride } = outcome;
  await offerTo([nearest], ride, rideId, cfg.priorityOfferTimeoutSec);
  const st = offers.get(rideId);
  st.timer = setTimeout(() => {
    rt.toUser(nearest.id, 'ride:offer_expired', { rideId });
    startBroadcast(rideId).catch((e) => console.error('startBroadcast', e.message));
  }, cfg.priorityOfferTimeoutSec * 1000);
}

// Phase 2: every other free, matching driver within range sees it at once. First to accept wins.
async function startBroadcast(rideId) {
  const outcome = await claimExclusively(async () => {
    const st = offers.get(rideId);
    if (!st) return { gone: true };
    const ride = await getRide(rideId);
    if (!ride || ride.status !== 'requested') {
      offers.delete(rideId);
      return { gone: true };
    }
    const inRange = await candidatesFor(ride, st.tried);
    const candidates = inRange.filter((d) => !isHeld(d.id, rideId));
    if (!candidates.length) {
      // Nobody nearby at all: give up straight away. Nearby but all busy on another offer: worth a
      // short retry before giving up, since that's usually a matter of seconds.
      if (inRange.length && (st.waits = (st.waits || 0) + 1) <= 6) return { retry: true };
      return { giveUp: true };
    }
    st.phase = 'broadcast';
    st.driverIds = new Set(candidates.map((c) => c.id));
    candidates.forEach((c) => st.tried.add(c.id));
    st.expiresAt = Date.now() + cfg.offerTimeoutSec * 1000;
    return { candidates, ride };
  });

  if (outcome.gone) return;
  const st = offers.get(rideId);
  if (outcome.retry) {
    st.driverIds = new Set();
    st.timer = setTimeout(() => startBroadcast(rideId).catch((e) => console.error('startBroadcast', e.message)), 5000);
    return;
  }
  if (outcome.giveUp) {
    offers.delete(rideId);
    rt.toAdmins('ride:unassigned', { rideId }); // dispatcher assigns by hand
    return;
  }
  const { candidates, ride } = outcome;
  await offerTo(candidates, ride, rideId, cfg.offerTimeoutSec);
  st.timer = setTimeout(() => {
    for (const id of st.driverIds) rt.toUser(id, 'ride:offer_expired', { rideId });
    offers.delete(rideId);
    rt.toAdmins('ride:unassigned', { rideId }); // dispatcher assigns by hand
  }, cfg.offerTimeoutSec * 1000);
}

// A ride booked without a chosen vehicle type is stored as vehicle_type = 'any'. Once a real driver
// is attached — by acceptOffer or assignDriver — swap in that driver's actual vehicle type and
// reprice the ride for it, using the same distance/trip details already quoted. A ride booked with a
// specific type is left untouched.
async function applyAssignedVehicle(client, ride, driverVehicleType) {
  if (ride.vehicle_type !== 'any') return;
  const rule = (await client.query('SELECT * FROM fare_rules WHERE vehicle_type = $1', [driverVehicleType])).rows[0];
  if (!rule) return; // the type was removed from the fare rules since booking; keep the estimate
  const { fare } = computeFare(rule, {
    distanceKm: Number(ride.distance_km),
    tripType: ride.trip_type,
    roundTrip: ride.round_trip,
    days: ride.days,
    when: ride.scheduled_at || ride.created_at,
  });
  await client.query('UPDATE rides SET vehicle_type = $2, fare_estimate = $3 WHERE id = $1', [ride.id, driverVehicleType, fare]);
}

async function acceptOffer(rideId, driverId) {
  const st = offers.get(rideId);
  if (!st || !st.driverIds.has(driverId)) throw new HttpError(409, 'This ride is no longer available');
  await db.tx(async (c) => {
    const d = await c.query(
      `UPDATE drivers SET status = 'busy' WHERE user_id = $1 AND status = 'online' AND approved RETURNING user_id, vehicle_type`,
      [driverId]
    );
    if (!d.rowCount) throw new HttpError(409, 'You are not available for rides');
    const r = await c.query(
      `UPDATE rides SET status = 'assigned', driver_id = $2, assigned_at = now()
       WHERE id = $1 AND status = 'requested' RETURNING *`,
      [rideId, driverId]
    );
    if (!r.rowCount) throw new HttpError(409, 'This ride was already taken');
    await applyAssignedVehicle(c, r.rows[0], d.rows[0].vehicle_type);
  });
  // If this was a broadcast, tell everyone else it's gone so their offer card clears right away.
  for (const id of st.driverIds) {
    if (id !== driverId) rt.toUser(id, 'ride:offer_expired', { rideId });
  }
  stopOffer(rideId);
  const ride = await getRide(rideId);
  broadcast(ride);
  notify(ride.customer_id, { en: 'Driver on the way', ta: 'ஓட்டுநர் வந்து கொண்டிருக்கிறார்' }, driverLine(ride), { rideId });
  return ride;
}

// The offer this driver is holding now, for a phone that opened from a push notification and missed the live event.
function currentOffer(driverId) {
  for (const [rideId, st] of offers) {
    if (!st.driverIds.has(driverId) || !st.expiresAt || st.expiresAt <= Date.now()) continue;
    return { rideId, expiresInSec: Math.max(1, Math.round((st.expiresAt - Date.now()) / 1000)) };
  }
  return null;
}

function rejectOffer(rideId, driverId) {
  const st = offers.get(rideId);
  if (!st || !st.driverIds.has(driverId)) return;
  if (st.phase === 'priority') {
    // The nearest driver passed: don't wait out the clock, open it to everyone else right away.
    clearTimeout(st.timer);
    startBroadcast(rideId).catch((e) => console.error('startBroadcast', e.message));
    return;
  }
  st.driverIds.delete(driverId);
  if (st.driverIds.size === 0) {
    // Everyone in this round said no; see if anyone new is free, otherwise start the give-up clock.
    clearTimeout(st.timer);
    startBroadcast(rideId).catch((e) => console.error('startBroadcast', e.message));
  }
}

// Dispatcher picks the driver (used for phone bookings and when nobody accepted).
async function assignDriver(rideId, driverId) {
  const previous = await db.tx(async (c) => {
    const ride = (await c.query('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId])).rows[0];
    if (!ride) throw new HttpError(404, 'Ride not found');
    if (!['scheduled', 'requested', 'assigned'].includes(ride.status)) {
      throw new HttpError(409, 'This ride can no longer be assigned');
    }
    const d = (await c.query('SELECT * FROM drivers WHERE user_id = $1 AND approved FOR UPDATE', [driverId])).rows[0];
    if (!d) throw new HttpError(404, 'Driver not found or not approved');
    if (d.status !== 'online' && ride.driver_id !== driverId) {
      throw new HttpError(409, d.status === 'busy' ? 'Driver is on another ride' : 'Driver is offline');
    }
    if (ride.driver_id && ride.driver_id !== driverId) {
      await c.query(`UPDATE drivers SET status = 'online' WHERE user_id = $1 AND status = 'busy'`, [ride.driver_id]);
    }
    await c.query(`UPDATE drivers SET status = 'busy' WHERE user_id = $1`, [driverId]);
    await c.query(
      `UPDATE rides SET status = 'assigned', driver_id = $2, assigned_at = now(), otp_attempts = 0 WHERE id = $1`,
      [rideId, driverId]
    );
    await applyAssignedVehicle(c, ride, d.vehicle_type);
    return ride.driver_id;
  });
  stopOffer(rideId);
  if (previous && previous !== driverId) rt.toUser(previous, 'ride:removed', { rideId });
  const ride = await getRide(rideId);
  broadcast(ride);
  rt.toUser(driverId, 'ride:assigned', { ride: present(ride, 'driver') });
  notify(driverId, { en: 'Ride assigned', ta: 'பயணம் ஒதுக்கப்பட்டது' }, `${ride.pickup_address} → ${ride.drop_address}`, { rideId }, 'offer');
  notify(ride.customer_id, { en: 'Driver on the way', ta: 'ஓட்டுநர் வந்து கொண்டிருக்கிறார்' }, driverLine(ride), { rideId });
  if (previous && previous !== driverId) {
    notify(previous, { en: 'Ride removed', ta: 'பயணம் நீக்கப்பட்டது' },
      { en: 'The office gave this ride to another driver.', ta: 'இந்தப் பயணத்தை அலுவலகம் வேறு ஓட்டுநரிடம் ஒதுக்கியது.' }, { rideId });
  }
  return ride;
}

/* ------------------------------------------------------- driver trip steps */

async function markArrived(rideId, driverId) {
  const r = await db.query(
    `UPDATE rides SET status = 'arrived', arrived_at = now()
     WHERE id = $1 AND driver_id = $2 AND status = 'assigned' RETURNING id`,
    [rideId, driverId]
  );
  if (!r.rowCount) throw new HttpError(409, 'Cannot mark arrival for this ride');
  const ride = await getRide(rideId);
  broadcast(ride);
  notify(ride.customer_id, { en: 'Your driver has arrived', ta: 'ஓட்டுநர் வந்துவிட்டார்' },
    { en: `Trip code: ${ride.start_otp}`, ta: `பயண OTP: ${ride.start_otp}` }, { rideId });
  return ride;
}

async function startRide(rideId, driverId, otp) {
  const ride = await getRide(rideId);
  if (!ride || ride.driver_id !== driverId) throw new HttpError(404, 'Ride not found');
  if (!['assigned', 'arrived'].includes(ride.status)) throw new HttpError(409, 'Cannot start this ride');
  const locked = new HttpError(423, 'Too many wrong codes. Please call the office.');
  if (ride.otp_attempts >= cfg.maxOtpAttempts) throw locked;

  if (ride.start_otp !== String(otp)) {
    const { rows } = await db.query(
      `UPDATE rides SET otp_attempts = otp_attempts + 1 WHERE id = $1 AND driver_id = $2 RETURNING otp_attempts`,
      [rideId, driverId]
    );
    if (rows[0]?.otp_attempts >= cfg.maxOtpAttempts) {
      rt.toAdmins('ride:otp_locked', { rideId });
      throw locked;
    }
    throw new HttpError(400, 'Wrong trip OTP. Ask the customer for the 4-digit code.');
  }
  const r = await db.query(
    `UPDATE rides SET status = 'started', started_at = now()
     WHERE id = $1 AND driver_id = $2 AND status IN ('assigned','arrived') AND otp_attempts < $3 RETURNING id`,
    [rideId, driverId, cfg.maxOtpAttempts]
  );
  if (!r.rowCount) throw new HttpError(409, 'Cannot start this ride');
  const updated = await getRide(rideId);
  broadcast(updated);
  return updated;
}

async function completeRide(rideId, driverId, { extraCharges = 0, waitingMin = 0, paymentMethod } = {}) {
  const ride = await getRide(rideId);
  if (!ride || ride.driver_id !== driverId) throw new HttpError(404, 'Ride not found');
  if (ride.status !== 'started') throw new HttpError(409, 'Ride has not started');
  if (extraCharges > cfg.extraChargesMax || waitingMin > cfg.waitingMaxMin) throw new HttpError(400, 'Extra charges are too high. Please call the office.');

  const rule = (await db.query('SELECT waiting_per_min FROM fare_rules WHERE vehicle_type = $1', [ride.vehicle_type])).rows[0];
  const finalFare = Math.round(ride.fare_estimate + extraCharges + waitingMin * (rule?.waiting_per_min || 0));
  const commission = Math.round(((finalFare * cfg.commissionPercent) / 100) * 100) / 100;

  await db.tx(async (c) => {
    const r = await c.query(
      `UPDATE rides SET status = 'completed', fare_final = $2, commission = $3,
         payment_method = COALESCE($4, payment_method), payment_status = 'paid', completed_at = now(),
         extra_charges = $5, waiting_min = $6
       WHERE id = $1 AND status = 'started' RETURNING id`,
      [rideId, finalFare, commission, paymentMethod || null, extraCharges, waitingMin]
    );
    if (!r.rowCount) throw new HttpError(409, 'Ride already completed');
    await c.query(`UPDATE drivers SET status = 'online' WHERE user_id = $1`, [driverId]);
  });
  const updated = await getRide(rideId);
  broadcast(updated);
  notify(updated.customer_id, { en: 'Trip complete', ta: 'பயணம் முடிந்தது' },
    { en: `Fare ₹${updated.fare_final}`, ta: `கட்டணம் ₹${updated.fare_final}` }, { rideId });
  return updated;
}

/* ------------------------------------------------------------ cancel, rate */

// A driver who keeps taking rides and giving them back is worse than one who never accepted.
// Past DRIVER_CANCEL_LIMIT_PER_DAY cancellations in a day, suspend them the same way an expired
// document does: approval is required again, and the office sees why in the driver's event history.
async function suspendIfTooManyCancels(driverId) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n FROM driver_events
     WHERE driver_id = $1 AND action = 'cancelled_ride'
       AND (at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date`,
    [driverId]
  );
  const cancelsToday = rows[0].n;
  if (cancelsToday < cfg.driverCancelLimitPerDay) return;
  const r = await db.query(
    `UPDATE drivers SET approved = FALSE, status = CASE WHEN status = 'busy' THEN status ELSE 'offline' END
     WHERE user_id = $1 AND approved RETURNING user_id`,
    [driverId]
  );
  if (!r.rowCount) return; // already suspended today; nothing new to do
  const note = `${cancelsToday} cancelled rides today (limit ${cfg.driverCancelLimitPerDay})`;
  await db.query(`INSERT INTO driver_events (driver_id, action, note) VALUES ($1, 'suspended', $2)`, [driverId, note]);
  const u = (await db.query('SELECT name FROM users WHERE id = $1', [driverId])).rows[0];
  rt.toAdmins('driver:status', { driverId, status: 'offline' });
  rt.toAdmins('driver:auto_suspended', { driverId, name: u?.name, note });
}

async function cancelRide(rideId, actor, reason) {
  const ride = await getRide(rideId);
  if (!ride) throw new HttpError(404, 'Ride not found');

  if (actor.role === 'driver') {
    if (ride.driver_id !== actor.id) throw new HttpError(403, 'Not your ride');
    if (!['assigned', 'arrived'].includes(ride.status)) throw new HttpError(409, 'Cannot cancel after the trip has started');
    await db.tx(async (c) => {
      await c.query(
        `UPDATE rides SET status = 'requested', driver_id = NULL, assigned_at = NULL, arrived_at = NULL, otp_attempts = 0
         WHERE id = $1 AND driver_id = $2 AND status IN ('assigned','arrived')`,
        [rideId, actor.id]
      );
      await c.query(`UPDATE drivers SET status = 'online' WHERE user_id = $1`, [actor.id]);
      await c.query(`INSERT INTO driver_events (driver_id, action, note) VALUES ($1, 'cancelled_ride', $2)`, [actor.id, `ride #${rideId}`]);
    });
    rt.toUser(actor.id, 'ride:removed', { rideId });
    const back = await getRide(rideId);
    broadcast(back);
    notify(back.customer_id, { en: 'Driver cancelled', ta: 'ஓட்டுநர் ரத்து செய்தார்' },
      { en: 'We are finding you another driver.', ta: 'உங்களுக்கு இன்னொரு ஓட்டுநரைத் தேடுகிறோம்.' }, { rideId });
    if (ride.auto_dispatch) dispatch(rideId, [actor.id]).catch((e) => console.error('dispatch', e.message));
    else rt.toAdmins('ride:unassigned', { rideId });
    await suspendIfTooManyCancels(actor.id);
    return back;
  }

  // Cancelling is for the customer, the driver and the dispatcher. The admin (manager) only watches.
  if (actor.role === 'admin') throw new HttpError(403, 'The manager cannot cancel rides. Ask a dispatcher.');
  const cancellable =
    actor.role === 'dispatcher' ? ['scheduled', 'requested', 'assigned', 'arrived', 'started'] : ['scheduled', 'requested', 'assigned', 'arrived'];
  if (actor.role === 'customer' && ride.customer_id !== actor.id) throw new HttpError(403, 'Not your ride');

  await db.tx(async (c) => {
    const r = await c.query(
      `UPDATE rides SET status = 'cancelled', cancel_reason = $2, cancelled_by = $3, cancelled_at = now()
       WHERE id = $1 AND status = ANY($4) RETURNING driver_id`,
      [rideId, reason || null, actor.role, cancellable]
    );
    if (!r.rowCount) throw new HttpError(409, 'This ride can no longer be cancelled');
    if (r.rows[0].driver_id) {
      await c.query(`UPDATE drivers SET status = 'online' WHERE user_id = $1 AND status = 'busy'`, [r.rows[0].driver_id]);
    }
  });
  stopOffer(rideId);
  const updated = await getRide(rideId);
  broadcast(updated);
  if (ride.driver_id) {
    rt.toUser(ride.driver_id, 'ride:removed', { rideId });
    if (actor.role !== 'driver') {
      notify(ride.driver_id, { en: 'Ride cancelled', ta: 'பயணம் ரத்து செய்யப்பட்டது' },
        reason || { en: 'This ride was cancelled.', ta: 'இந்தப் பயணம் ரத்து செய்யப்பட்டது.' }, { rideId });
    }
  }
  if (actor.role === 'dispatcher') {
    notify(ride.customer_id, { en: 'Ride cancelled', ta: 'பயணம் ரத்து செய்யப்பட்டது' },
      { en: 'Your ride was cancelled by the office.', ta: 'உங்கள் பயணத்தை அலுவலகம் ரத்து செய்தது.' }, { rideId });
  }
  return updated;
}

async function rateRide(rideId, customerId, rating, review) {
  await db.tx(async (c) => {
    const r = await c.query(
      `UPDATE rides SET rating = $3, review = $4
       WHERE id = $1 AND customer_id = $2 AND status = 'completed' AND rating IS NULL RETURNING driver_id`,
      [rideId, customerId, rating, review || null]
    );
    if (!r.rowCount) throw new HttpError(409, 'This ride cannot be rated');
    await c.query(
      'UPDATE drivers SET rating_sum = rating_sum + $2, rating_count = rating_count + 1 WHERE user_id = $1',
      [r.rows[0].driver_id, rating]
    );
  });
  return getRide(rideId);
}

/* -------------------------------------------------------------- background */

async function recover() {
  const { rows } = await db.query(`SELECT id FROM rides WHERE status = 'requested' AND auto_dispatch`);
  for (const r of rows) dispatch(r.id).catch((e) => console.error('recover', e.message));
}

async function tick() {
  // Scheduled rides enter the queue shortly before pickup time.
  const due = await db.query(
    `UPDATE rides SET status = 'requested'
     WHERE status = 'scheduled' AND scheduled_at <= now() + ($1 || ' minutes')::interval RETURNING id, auto_dispatch`,
    [String(cfg.scheduleLeadMin)]
  );
  for (const r of due.rows) {
    broadcast(await getRide(r.id));
    if (r.auto_dispatch) dispatch(r.id).catch((e) => console.error('dispatch', e.message));
    else rt.toAdmins('ride:unassigned', { rideId: r.id });
  }
  // Drivers with an expired licence, RC or insurance are suspended until the admin re-approves them.
  const expired = await db.query(
    `UPDATE drivers SET approved = FALSE, status = CASE WHEN status = 'busy' THEN status ELSE 'offline' END
     WHERE approved AND (licence_expiry < (now() AT TIME ZONE 'Asia/Kolkata')::date
        OR rc_expiry < (now() AT TIME ZONE 'Asia/Kolkata')::date
        OR insurance_expiry < (now() AT TIME ZONE 'Asia/Kolkata')::date)
     RETURNING user_id`
  );
  for (const d of expired.rows) {
    await db.query(`INSERT INTO driver_events (driver_id, action, note) VALUES ($1, 'suspended', 'document expired')`, [d.user_id]);
    rt.toAdmins('driver:status', { driverId: d.user_id, status: 'offline' });
  }
  // Drivers who stopped sending location are shown offline.
  await db.query(`UPDATE drivers SET status = 'offline' WHERE status = 'online' AND last_seen < now() - interval '10 minutes'`);
}

let timer = null;
const startScheduler = () => {
  timer = setInterval(() => tick().catch((e) => console.error('tick', e.message)), 30000);
  return recover();
};
const stopScheduler = () => {
  clearInterval(timer);
  for (const id of [...offers.keys()]) stopOffer(id);
};

/* --------------------------------------------------- customer picks a driver */

// While a ride is still looking for a driver, the customer can see who is free nearby and ask one of
// them directly. Only what a customer needs to choose is shown: first name, vehicle, rating, trips,
// how far away they are and the fare for that vehicle. Never a phone number or the full name.
const SUGGEST_RADIUS_KM = 15;

async function suggestDrivers(rideId, customerId) {
  const ride = await getRide(rideId);
  if (!ride || ride.customer_id !== customerId) throw new HttpError(404, 'Ride not found');
  if (ride.status !== 'requested') return [];

  const { rows } = await db.query(
    `SELECT d.user_id, u.name, d.lat, d.lng, d.vehicle_type, d.vehicle_model, d.seats,
            CASE WHEN d.rating_count > 0 THEN ROUND(d.rating_sum::numeric / d.rating_count, 1) END AS rating,
            d.rating_count,
            (SELECT COUNT(*)::int FROM rides x WHERE x.driver_id = d.user_id AND x.status = 'completed') AS trips,
            EXISTS (SELECT 1 FROM driver_documents p WHERE p.driver_id = d.user_id AND p.kind = 'photo') AS has_photo
     FROM drivers d JOIN users u ON u.id = d.user_id
     WHERE d.approved AND d.status = 'online' AND d.lat IS NOT NULL AND d.last_seen > now() - interval '2 minutes'`
  );
  const rules = new Map((await db.query('SELECT * FROM fare_rules')).rows.map((r) => [r.vehicle_type, r]));
  const pickup = { lat: ride.pickup_lat, lng: ride.pickup_lng };

  return rows
    .filter((d) => ride.vehicle_type === 'any' || d.vehicle_type === ride.vehicle_type)
    .filter((d) => !isHeld(d.user_id, rideId))
    .map((d) => ({ d, km: haversineKm(d, pickup) }))
    .filter(({ km }) => km <= SUGGEST_RADIUS_KM)
    .sort((a, b) => a.km - b.km)
    .slice(0, 10)
    .map(({ d, km }) => {
      const rule = rules.get(d.vehicle_type);
      const fare = rule
        ? computeFare(rule, {
            distanceKm: Number(ride.distance_km), tripType: ride.trip_type, roundTrip: ride.round_trip,
            days: ride.days, when: ride.scheduled_at || ride.created_at,
          }).fare
        : Number(ride.fare_estimate);
      return {
        id: d.user_id,
        firstName: String(d.name || 'Driver').trim().split(/\s+/)[0],
        vehicleType: d.vehicle_type,
        vehicleLabel: rule?.label || d.vehicle_type,
        vehicleModel: d.vehicle_model,
        seats: d.seats,
        rating: d.rating == null ? null : Number(d.rating),
        ratingCount: d.rating_count,
        trips: d.trips,
        hasPhoto: d.has_photo,
        km: round1(km),
        etaMin: Math.max(1, Math.round((km / 30) * 60)),
        fare,
      };
    });
}

// Offers the waiting ride to the driver the customer chose, and only to them, for the usual time.
// If they say no or do not answer, normal dispatch carries on without them.
async function requestDriver(rideId, customerId, driverId) {
  const pick = (await suggestDrivers(rideId, customerId)).find((d) => d.id === driverId);
  if (!pick) throw new HttpError(409, 'That driver is no longer available. Please choose another.');

  const outcome = await claimExclusively(async () => {
    if (isHeld(driverId, rideId)) return { held: true };
    const ride = await getRide(rideId);
    if (!ride || ride.status !== 'requested') return { gone: true };
    const prev = offers.get(rideId);
    if (prev) for (const id of prev.driverIds) if (id !== driverId) rt.toUser(id, 'ride:offer_expired', { rideId });
    const tried = new Set(prev ? prev.tried : []);
    tried.add(driverId);
    stopOffer(rideId);
    offers.set(rideId, {
      phase: 'priority', driverIds: new Set([driverId]), tried, timer: null, waits: 0,
      expiresAt: Date.now() + cfg.offerTimeoutSec * 1000,
    });
    return { ride };
  });
  if (outcome.held) throw new HttpError(409, 'That driver just got another request. Please choose someone else.');
  if (outcome.gone) throw new HttpError(409, 'This ride is no longer waiting for a driver');

  await offerTo([{ id: driverId, km: pick.km }], outcome.ride, rideId, cfg.offerTimeoutSec);
  const st = offers.get(rideId);
  st.timer = setTimeout(() => {
    rt.toUser(driverId, 'ride:offer_expired', { rideId });
    dispatch(rideId, [...st.tried]).catch((e) => console.error('dispatch', e.message));
  }, cfg.offerTimeoutSec * 1000);
  return { ok: true, driverId, expiresInSec: cfg.offerTimeoutSec };
}

module.exports = {
  ACTIVE, SELECT, getRide, present, broadcast, findOrCreateCustomer, createRide,
  acceptOffer, currentOffer, rideForDriver, rejectOffer, assignDriver, markArrived, startRide, completeRide,
  cancelRide, rateRide, startScheduler, stopScheduler, tick, suggestDrivers, requestDriver,
};
