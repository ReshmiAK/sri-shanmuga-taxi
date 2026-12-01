// Runs the real server against a real PostgreSQL database (default: taxi_test on localhost).
//   createdb taxi_test   (or set TEST_DATABASE_URL)   then   npm test
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://taxi:taxi@localhost:5432/taxi_test';
process.env.OTP_DEV_MODE = 'true';
process.env.JWT_SECRET = 'test-secret';
process.env.ROUTING_PROVIDER = 'haversine';
process.env.ADMIN_PHONE = '9000000001';
process.env.ADMIN_PASSWORD = 'admin-pass-1';
process.env.COMMISSION_PERCENT = '10';
process.env.API_RATE_LIMIT_PER_MIN = '100000'; // the limiter itself is tested below with low numbers
process.env.API_RATE_LIMIT_ANON_PER_MIN = '100000';
process.env.PRIORITY_OFFER_TIMEOUT_SEC = '8'; // pinned, so a longer window in a developer's own .env cannot change what the tests expect
process.env.OFFER_TIMEOUT_SEC = '20';
process.env.DISPATCH_RADIUS_KM = '8';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { io } = require('socket.io-client');
const { isNightIST } = require('../src/utils');

// Mirrors backend/src/services/fare.js's computeFare, so tests check real behaviour rather than
// hardcoding numbers that would silently go stale if the default fare_rules ever change.
function expectedFare(rule, { distanceKm, tripType = 'local', roundTrip = false, days = 1, when = new Date() }) {
  const billedKm = Math.round(distanceKm * (roundTrip ? 2 : 1) * 10) / 10;
  if (tripType === 'outstation') {
    const effectiveKm = Math.max(billedKm, rule.outstationMinKmDay * days);
    return Math.round(effectiveKm * rule.outstationPerKm + rule.driverAllowanceDay * days);
  }
  const extraKm = Math.max(0, billedKm - rule.baseKm);
  let fare = rule.baseFare + extraKm * rule.perKm;
  if (isNightIST(when)) fare *= 1 + rule.nightPercent / 100;
  return Math.round(Math.max(fare, rule.minFare));
}

let server, base, db;
const sockets = [];

const PICKUP = { lat: 12.1277, lng: 78.1579, address: 'Dharmapuri Bus Stand' };
const DROP = { lat: 12.15, lng: 78.17, address: 'Collector Office' };
const SALEM = { lat: 11.6643, lng: 78.146, address: 'Salem' };

async function api(method, url, body, token) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}
const ok = async (...args) => {
  const r = await api(...args);
  assert.ok(r.status < 300, `${args[0]} ${args[1]} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0]);
const DOC_FIELDS = { licenceNo: 'TN0120240001234', licenceExpiry: '2099-01-01', rcExpiry: '2099-01-01', insuranceExpiry: '2099-01-01' };

async function uploadDoc(driverId, kind, token, body = JPEG, type = 'image/jpeg') {
  const res = await fetch(`${base}/api/admin/drivers/${driverId}/documents/${kind}`, {
    method: 'PUT', headers: { 'Content-Type': type, Authorization: `Bearer ${token}` }, body,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function uploadVehicleDoc(vehicleId, kind, token, body = JPEG, type = 'image/jpeg') {
  const res = await fetch(`${base}/api/admin/vehicles/${vehicleId}/documents/${kind}`, {
    method: 'PUT', headers: { 'Content-Type': type, Authorization: `Bearer ${token}` }, body,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

// Companies own their cars: the admin adds the vehicle first, with valid RC and insurance dates.
async function addVehicle(admin, fields) {
  return ok('POST', '/api/admin/vehicles', { rcExpiry: '2099-01-01', insuranceExpiry: '2099-01-01', ...fields }, admin.token);
}

// Adds a vehicle and a driver on it, uploads every document and approves the driver, as the office would.
async function addApprovedDriver(admin, fields) {
  const { phone, name, ...vehicleFields } = fields;
  const v = await addVehicle(admin, vehicleFields);
  for (const kind of ['rc', 'insurance']) assert.equal((await uploadVehicleDoc(v.id, kind, admin.token)).status, 200);
  const d = await ok('POST', '/api/admin/drivers', { phone, name, vehicleId: v.id, licenceNo: DOC_FIELDS.licenceNo, licenceExpiry: DOC_FIELDS.licenceExpiry }, admin.token);
  for (const kind of ['photo', 'licence']) assert.equal((await uploadDoc(d.id, kind, admin.token)).status, 200);
  await ok('PATCH', `/api/admin/drivers/${d.id}`, { approved: true }, admin.token);
  return d;
}

// The dispatcher takes bookings and assigns rides; the admin (manager) cannot. Made once, by the admin.
let dispatcherLogin;
async function dispatcherFor(admin) {
  if (!dispatcherLogin) {
    await ok('POST', '/api/admin/dispatchers', { phone: '9000000990', name: 'Test Dispatcher', password: 'dispatch-pass-1' }, admin.token);
    dispatcherLogin = await ok('POST', '/api/auth/admin-login', { phone: '9000000990', password: 'dispatch-pass-1' });
  }
  return dispatcherLogin;
}

async function loginWithOtp(phone, name) {
  const { devOtp } = await ok('POST', '/api/auth/send-otp', { phone });
  assert.match(devOtp, /^\d{6}$/);
  return ok('POST', '/api/auth/verify-otp', { phone, otp: devOtp, name });
}

function connect(token) {
  const s = io(base, { auth: { token }, transports: ['websocket'] });
  sockets.push(s);
  return new Promise((resolve, reject) => {
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}
const waitFor = (socket, event, ms = 4000) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), ms);
    socket.once(event, (p) => {
      clearTimeout(t);
      resolve(p);
    });
  });

before(async () => {
  const env = { ...process.env };
  const adminUrl = env.DATABASE_URL.replace(/\/[^/]+$/, '/postgres');
  const { Client } = require('pg');
  const c = new Client({ connectionString: adminUrl });
  await c.connect();
  const name = env.DATABASE_URL.split('/').pop();
  await c.query(`DROP DATABASE IF EXISTS ${name}`);
  await c.query(`CREATE DATABASE ${name}`);
  await c.end();
  execFileSync('node', [path.join(__dirname, '../src/migrate.js')], { env, stdio: 'pipe' });

  db = require('../src/db');
  const app = require('../src/server');
  server = await app.start(0);
  base = `http://127.0.0.1:${server.address().port}`;
  server.stopFn = app.stop;
});

after(async () => {
  sockets.forEach((s) => s.close());
  await server.stopFn(server);
  await db.pool.end();
});

test('full ride: book, offer, accept, arrive, start, complete, rate', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  assert.equal(admin.user.role, 'admin');
  assert.equal((await api('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'nope' })).status, 401);

  const d1 = await addApprovedDriver(admin, {
    phone: '9000000011', name: 'Murugan', vehicleType: 'hatchback', vehicleNumber: 'tn 29 ab 1234',
  });
  assert.equal(d1.vehicleNumber, 'TN 29 AB 1234');

  const driver = await loginWithOtp('9000000011');
  assert.equal(driver.user.role, 'driver');
  await ok('POST', '/api/driver/status', { online: true, lat: 12.129, lng: 78.157 }, driver.token);

  const cust = await loginWithOtp('9000000021', 'Priya');
  assert.equal(cust.user.role, 'customer');

  // Estimate priced for every vehicle type
  const rules = await ok('GET', '/api/fares', null, cust.token);
  const est = await ok('POST', '/api/rides/estimate', { pickup: PICKUP, drop: DROP }, cust.token);
  assert.equal(est.options.length, 4);
  const hatch = est.options.find((o) => o.vehicleType === 'hatchback');
  const hatchRule = rules.find((r) => r.vehicleType === 'hatchback');
  assert.equal(hatch.fare, expectedFare(hatchRule, { distanceKm: est.distanceKm }), `fare ${hatch.fare} for ${est.distanceKm} km`);

  const dSock = await connect(driver.token);
  const cSock = await connect(cust.token);
  const offerP = waitFor(dSock, 'ride:offer');

  const ride = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'hatchback' }, cust.token);
  assert.equal(ride.status, 'requested');
  assert.equal(ride.fareEstimate, hatch.fare);
  assert.match(ride.startOtp, /^\d{4}$/);

  const offer = await offerP;
  assert.equal(offer.ride.id, ride.id);
  assert.equal(offer.ride.startOtp, undefined, 'driver must not see the trip OTP');

  // A second booking while one is active is blocked
  const dup = await api('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'hatchback' }, cust.token);
  assert.equal(dup.status, 409);

  const updates = [];
  cSock.on('ride:update', (r) => updates.push(r.status));
  const accepted = await ok('POST', `/api/driver/rides/${ride.id}/accept`, null, driver.token);
  assert.equal(accepted.status, 'assigned');
  assert.equal(accepted.driverName, 'Murugan');
  assert.equal(accepted.driverRating, null, 'a new driver has no rating yet');
  assert.equal(accepted.driverRatingCount, 0);
  assert.equal(accepted.driverTrips, 0, 'completed trips so far');

  // Live location reaches the customer while the ride is assigned
  const locP = waitFor(cSock, 'ride:driver_location');
  await ok('POST', '/api/driver/location', { lat: 12.128, lng: 78.158 }, driver.token);
  assert.equal((await locP).rideId, ride.id);

  await ok('POST', `/api/driver/rides/${ride.id}/arrived`, null, driver.token);
  const wrong = await api('POST', `/api/driver/rides/${ride.id}/start`, { otp: '0000' === ride.startOtp ? '1111' : '0000' }, driver.token);
  assert.equal(wrong.status, 400);
  await ok('POST', `/api/driver/rides/${ride.id}/start`, { otp: ride.startOtp }, driver.token);

  const done = await ok('POST', `/api/driver/rides/${ride.id}/complete`, { extraCharges: 50, waitingMin: 5 }, driver.token);
  assert.equal(done.status, 'completed');
  assert.equal(done.fareFinal, Math.round(ride.fareEstimate + 50 + 5 * 1)); // hatchback waiting Rs 1/min
  assert.equal(done.commission, Math.round(done.fareFinal * 10) / 100);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(updates.slice(-3), ['arrived', 'started', 'completed']);

  const earnings = await ok('GET', '/api/driver/earnings', null, driver.token);
  assert.equal(earnings.today.trips, 1);
  assert.equal(earnings.today.gross, done.fareFinal);

  await ok('POST', `/api/rides/${ride.id}/rate`, { rating: 5, review: 'Good' }, cust.token);
  assert.equal((await api('POST', `/api/rides/${ride.id}/rate`, { rating: 4 }, cust.token)).status, 409);
  const me = await ok('GET', '/api/me', null, driver.token);
  assert.equal(me.driver.rating, 5);
  assert.equal(me.driver.status, 'online'); // free again after completing

  const hist = await ok('GET', '/api/rides', null, cust.token);
  assert.equal(hist.length, 1);
  const rep = await ok('GET', '/api/admin/reports', null, admin.token);
  assert.equal(rep.daily[0].trips, 1);
  assert.equal(rep.drivers[0].name, 'Murugan');
});

test('rejecting the priority offer opens it to the rest; cancel frees the driver', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  await addApprovedDriver(admin, { phone: '9000000012', name: 'Selvam', vehicleType: 'hatchback', vehicleNumber: 'TN 29 CD 5678' });
  const d2 = await loginWithOtp('9000000012');
  await ok('POST', '/api/driver/status', { online: true, lat: 12.14, lng: 78.16 }, d2.token); // farther than Murugan
  const d1 = await loginWithOtp('9000000011');
  const cust = await loginWithOtp('9000000022', 'Ravi');

  const s1 = await connect(d1.token);
  const s2 = await connect(d2.token);
  const offer1 = waitFor(s1, 'ride:offer');
  const ride = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'hatchback' }, cust.token);
  await offer1; // nearest driver gets exclusive first refusal

  const offer2 = waitFor(s2, 'ride:offer');
  await ok('POST', `/api/driver/rides/${ride.id}/reject`, null, d1.token);
  assert.equal((await offer2).ride.id, ride.id); // opened to everyone else immediately, not after waiting out the clock

  // Only a driver the ride is currently offered to may accept
  assert.equal((await api('POST', `/api/driver/rides/${ride.id}/accept`, null, d1.token)).status, 409);
  await ok('POST', `/api/driver/rides/${ride.id}/accept`, null, d2.token);
  assert.equal((await ok('GET', '/api/me', null, d2.token)).driver.status, 'busy');

  const cancelled = await ok('POST', `/api/rides/${ride.id}/cancel`, { reason: 'Changed plan' }, cust.token);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal((await ok('GET', '/api/me', null, d2.token)).driver.status, 'online');
});

test('once broadcast, several drivers see the same ride; first to accept wins, the rest see it vanish', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const near = await addApprovedDriver(admin, { phone: '9000000013', name: 'Near', vehicleType: 'sedan', vehicleNumber: 'TN 29 BC 0001' });
  await addApprovedDriver(admin, { phone: '9000000014', name: 'Far A', vehicleType: 'sedan', vehicleNumber: 'TN 29 BC 0002' });
  await addApprovedDriver(admin, { phone: '9000000015', name: 'Far B', vehicleType: 'sedan', vehicleNumber: 'TN 29 BC 0003' });
  const dNear = await loginWithOtp('9000000013');
  const dFarA = await loginWithOtp('9000000014');
  const dFarB = await loginWithOtp('9000000015');
  await ok('POST', '/api/driver/status', { online: true, lat: 12.128, lng: 78.158 }, dNear.token); // nearest: gets priority alone
  await ok('POST', '/api/driver/status', { online: true, lat: 12.14, lng: 78.16 }, dFarA.token);
  await ok('POST', '/api/driver/status', { online: true, lat: 12.145, lng: 78.165 }, dFarB.token);
  const cust = await loginWithOtp('9000000023', 'Broadcast Test');

  const sFarA = await connect(dFarA.token);
  const sFarB = await connect(dFarB.token);
  const offerFarA = waitFor(sFarA, 'ride:offer');
  const offerFarB = waitFor(sFarB, 'ride:offer');
  const ride = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'sedan' }, cust.token);

  // Nobody but the nearest driver hears about it during the priority window
  await assert.rejects(Promise.race([offerFarA, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 300))]));

  // The nearest driver passes: now both farther drivers see it at the same time
  await ok('POST', `/api/driver/rides/${ride.id}/reject`, null, dNear.token);
  const [a, b] = await Promise.all([offerFarA, offerFarB]);
  assert.equal(a.ride.id, ride.id);
  assert.equal(b.ride.id, ride.id);

  const goneForB = waitFor(sFarB, 'ride:offer_expired');
  await ok('POST', `/api/driver/rides/${ride.id}/accept`, null, dFarA.token);
  assert.equal((await goneForB).rideId, ride.id); // the one who lost the race is told immediately
  assert.equal((await api('POST', `/api/driver/rides/${ride.id}/accept`, null, dFarB.token)).status, 409);

  const winner = await ok('GET', '/api/me', null, dFarA.token);
  const settled = await ok('GET', `/api/rides/${ride.id}`, null, dFarA.token);
  assert.equal(settled.driverId, winner.id);
  assert.equal(settled.status, 'assigned');
  assert.equal((await ok('GET', '/api/me', null, dFarB.token)).driver.status, 'online'); // the loser stays free
  assert.equal((await ok('GET', '/api/admin/drivers', null, admin.token)).find((d) => d.id === near.id).status, 'online'); // passing cost the nearest driver nothing

  // Leave both idle drivers offline: other tests assume they're the only sedan driver around.
  await ok('POST', '/api/driver/status', { online: false }, dNear.token);
  await ok('POST', '/api/driver/status', { online: false }, dFarB.token);
});

test('phone booking: unassigned alert, manual assign, outstation pricing, permissions', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const disp = await dispatcherFor(admin);
  const aSock = await connect(admin.token);
  const d1 = await loginWithOtp('9000000011');
  const cust = await loginWithOtp('9000000021');

  // Nobody online for SUV: ride waits and the dispatcher is alerted
  const alert = waitFor(aSock, 'ride:unassigned');
  const phoneRide = await ok('POST', '/api/admin/rides', {
    customerPhone: '+91 90000 00031', customerName: 'Caller Anna', pickup: PICKUP, drop: DROP, vehicleType: 'suv',
  }, disp.token);
  assert.equal(phoneRide.source, 'phone');
  assert.equal(phoneRide.status, 'requested');
  assert.equal((await alert).rideId, phoneRide.id);

  // Dispatcher hands it to an offline driver: refused; online driver of another type: allowed
  const bad = await api('POST', `/api/admin/rides/${phoneRide.id}/assign`, { driverId: 99999 }, disp.token);
  assert.equal(bad.status, 404);
  const me = await ok('GET', '/api/me', null, d1.token);
  await ok('POST', `/api/admin/rides/${phoneRide.id}/assign`, { driverId: me.id }, disp.token);
  const asg = await ok('GET', `/api/rides/${phoneRide.id}`, null, admin.token);
  assert.equal(asg.status, 'assigned');
  assert.equal(asg.driverId, me.id);

  // Driver gives the ride back: it returns to the dispatcher queue
  const back = await ok('POST', `/api/rides/${phoneRide.id}/cancel`, {}, d1.token);
  assert.equal(back.status, 'requested');
  assert.equal(back.driverId, null);
  await ok('POST', `/api/admin/rides/${phoneRide.id}/cancel`, { reason: 'Test' }, disp.token);

  // Outstation: per km, floored at outstationMinKmDay km/day, plus a flat driver allowance per day
  const outRules = await ok('GET', '/api/fares', null, cust.token);
  const sedanRule = outRules.find((r) => r.vehicleType === 'sedan');
  const est = await ok('POST', '/api/rides/estimate', { pickup: PICKUP, drop: SALEM, tripType: 'outstation' }, cust.token);
  const sedan = est.options.find((o) => o.vehicleType === 'sedan');
  assert.equal(sedan.fare, expectedFare(sedanRule, { distanceKm: est.distanceKm, tripType: 'outstation' }), `sedan outstation fare ${sedan.fare}`);
  assert.ok(sedan.fare > sedanRule.driverAllowanceDay, 'the road distance or the daily minimum, whichever is bigger, still gets priced in');

  // A round trip bills both legs (unless the daily minimum already covers it)
  const rt = await ok('POST', '/api/rides/estimate', { pickup: PICKUP, drop: SALEM, tripType: 'outstation', roundTrip: true }, cust.token);
  assert.equal(
    rt.options.find((o) => o.vehicleType === 'sedan').fare,
    expectedFare(sedanRule, { distanceKm: est.distanceKm, tripType: 'outstation', roundTrip: true })
  );

  // A multi-day outstation trip bills the driver allowance for every day
  const days3 = await ok('POST', '/api/rides/estimate', { pickup: PICKUP, drop: SALEM, tripType: 'outstation', roundTrip: true, days: 3 }, cust.token);
  assert.equal(
    days3.options.find((o) => o.vehicleType === 'sedan').fare,
    expectedFare(sedanRule, { distanceKm: est.distanceKm, tripType: 'outstation', roundTrip: true, days: 3 })
  );

  // Local trips get a night surcharge between 10pm and 5am India time; scheduling one confirms it prices in
  const localRule = outRules.find((r) => r.vehicleType === 'sedan');
  const midnightIST = new Date();
  midnightIST.setUTCHours(19, 0, 0, 0); // ~00:30 IST, safely inside the 10pm-5am window
  if (midnightIST.getTime() < Date.now()) midnightIST.setUTCDate(midnightIST.getUTCDate() + 1);
  const nightEst = await ok('POST', '/api/rides/estimate', { pickup: PICKUP, drop: DROP, scheduledAt: midnightIST.toISOString() }, cust.token);
  const nightSedan = nightEst.options.find((o) => o.vehicleType === 'sedan');
  assert.equal(nightSedan.fare, expectedFare(localRule, { distanceKm: nightEst.distanceKm, when: midnightIST }));
  assert.ok(isNightIST(midnightIST), 'sanity check on the test itself: this instant really is inside the night window');
  const tooLong = await api('POST', '/api/rides/estimate', { pickup: PICKUP, drop: SALEM, tripType: 'local' }, cust.token);
  assert.equal(tooLong.status, 400);

  // Scheduled ride stays scheduled
  const later = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
  const sched = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'sedan', scheduledAt: later }, cust.token);
  assert.equal(sched.status, 'scheduled');
  await ok('POST', `/api/rides/${sched.id}/cancel`, {}, cust.token);

  // Permissions and validation
  assert.equal((await api('GET', '/api/admin/dashboard', null, cust.token)).status, 403);
  assert.equal((await api('GET', '/api/admin/dashboard')).status, 401);
  assert.equal((await api('POST', '/api/driver/status', { online: true }, cust.token)).status, 403);
  assert.equal((await api('POST', '/api/auth/send-otp', { phone: '12345' })).status, 400);
  const other = await loginWithOtp('9000000099', 'Other');
  assert.equal((await api('GET', `/api/rides/${phoneRide.id}`, null, other.token)).status, 404);

  const dash = await ok('GET', '/api/admin/dashboard', null, admin.token);
  assert.equal(typeof dash.driversOnline, 'number');
  const fares = await ok('GET', '/api/admin/fares', null, admin.token);
  const rule = fares.find((f) => f.vehicleType === 'sedan');
  const { vehicleType, sortOrder, ...editable } = rule;
  const updated = await ok('PUT', '/api/admin/fares/sedan', { ...editable, perKm: 18 }, admin.token);
  assert.equal(updated.find((f) => f.vehicleType === 'sedan').perKm, 18);
});

test('a new driver stays blocked until the admin has checked and approved the documents', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const veh = await addVehicle(admin, { vehicleType: 'sedan', vehicleNumber: 'TN 29 EF 9999' });
  const d = await ok('POST', '/api/admin/drivers', {
    phone: '9000000031', name: 'Ravi', vehicleId: veh.id, licenceNo: 'TN0120240001234', licenceExpiry: '2099-01-01',
  }, admin.token);
  assert.equal(d.approved, false, 'new drivers start unapproved');
  assert.equal(d.vehicleNumber, 'TN 29 EF 9999', 'the driver carries the allocated vehicle');
  const ravi = await loginWithOtp('9000000031');
  assert.equal(ravi.user.role, 'driver');
  assert.equal((await api('POST', '/api/driver/status', { online: true, lat: 12.13, lng: 78.16 }, ravi.token)).status, 403);

  // Cannot approve with documents missing
  const early = await api('PATCH', `/api/admin/drivers/${d.id}`, { approved: true }, admin.token);
  assert.equal(early.status, 409);
  assert.match(early.body.error, /Upload the/);

  // Upload validation: wrong type, file that is not what it claims, bad kind, non-admin, too large
  assert.equal((await uploadDoc(d.id, 'photo', admin.token, Buffer.from('hello'), 'text/plain')).status, 400);
  assert.equal((await uploadDoc(d.id, 'photo', admin.token, Buffer.from('not a jpeg at all'))).status, 400);
  assert.equal((await uploadDoc(d.id, 'passport', admin.token)).status, 400);
  assert.equal((await uploadDoc(d.id, 'rc', admin.token)).status, 400, 'RC belongs to the vehicle, not the driver');
  assert.equal((await uploadDoc(d.id, 'photo', ravi.token)).status, 403);
  assert.equal((await uploadDoc(d.id, 'photo', admin.token, Buffer.alloc(3.5 * 1024 * 1024, 0xff))).status, 413);
  assert.equal((await uploadVehicleDoc(veh.id, 'photo', admin.token)).status, 400, 'a vehicle has no photo document');
  assert.equal((await uploadVehicleDoc(veh.id, 'rc', ravi.token)).status, 403);

  for (const kind of ['photo', 'licence']) await uploadDoc(d.id, kind, admin.token);
  await uploadVehicleDoc(veh.id, 'rc', admin.token);
  assert.match((await api('PATCH', `/api/admin/drivers/${d.id}`, { approved: true }, admin.token)).body.error, /insurance/);
  await uploadVehicleDoc(veh.id, 'insurance', admin.token);

  // An expired vehicle document blocks approval, and nothing is half-saved
  await ok('PATCH', `/api/admin/vehicles/${veh.id}`, { insuranceExpiry: '2020-01-01' }, admin.token);
  const expired = await api('PATCH', `/api/admin/drivers/${d.id}`, { approved: true }, admin.token);
  assert.equal(expired.status, 409);
  assert.match(expired.body.error, /expired/);
  assert.equal((await ok('GET', '/api/admin/drivers', null, admin.token)).find((x) => x.id === d.id).approved, false);

  await ok('PATCH', `/api/admin/vehicles/${veh.id}`, { insuranceExpiry: '2099-01-01' }, admin.token);
  const approved = await ok('PATCH', `/api/admin/drivers/${d.id}`, { approved: true }, admin.token);
  assert.equal(approved.approved, true);
  assert.deepEqual([...approved.documents].sort(), ['insurance', 'licence', 'photo', 'rc']);
  await ok('POST', '/api/driver/status', { online: true, lat: 12.13, lng: 78.16 }, ravi.token);

  // Documents can be viewed by the admin only
  const doc = await fetch(`${base}/api/admin/drivers/${d.id}/documents/licence`, { headers: { Authorization: `Bearer ${admin.token}` } });
  assert.equal(doc.status, 200);
  assert.equal(doc.headers.get('content-type'), 'image/jpeg');
  assert.equal((await api('GET', `/api/admin/drivers/${d.id}/documents/licence`, null, ravi.token)).status, 403);
  const vdoc = await fetch(`${base}/api/admin/vehicles/${veh.id}/documents/rc`, { headers: { Authorization: `Bearer ${admin.token}` } });
  assert.equal(vdoc.status, 200);
  assert.equal((await api('GET', `/api/admin/vehicles/${veh.id}/documents/rc`, null, ravi.token)).status, 403);

  // A document that expires later suspends the driver automatically
  await ok('PATCH', `/api/admin/vehicles/${veh.id}`, { rcExpiry: '2020-01-01' }, admin.token);
  await require('../src/services/rides').tick();
  const after = (await ok('GET', '/api/admin/drivers', null, admin.token)).find((x) => x.id === d.id);
  assert.equal(after.approved, false);
  assert.equal(after.status, 'offline');
  const events = await ok('GET', `/api/admin/drivers/${d.id}/events`, null, admin.token);
  assert.deepEqual(events.map((e) => e.action).slice(0, 2), ['suspended', 'approved']);
});

test('only an admin adds company vehicles, and a driver needs a free one allocated', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const cust = await loginWithOtp('9000000091', 'Not Admin');

  // Only the admin can see or add vehicles
  assert.equal((await api('GET', '/api/admin/vehicles', null, cust.token)).status, 403);
  assert.equal((await api('POST', '/api/admin/vehicles', { vehicleType: 'sedan', vehicleNumber: 'TN 29 ZZ 0001' }, cust.token)).status, 403);
  assert.equal((await api('GET', '/api/admin/vehicles')).status, 401);

  // Vehicle validation
  assert.equal((await api('POST', '/api/admin/vehicles', { vehicleType: 'spaceship', vehicleNumber: 'TN 29 ZZ 0002' }, admin.token)).status, 400);
  const v1 = await ok('POST', '/api/admin/vehicles', { vehicleType: 'sedan', vehicleNumber: 'tn 29 zz 1001', vehicleModel: 'Dzire' }, admin.token);
  const v2 = await addVehicle(admin, { vehicleType: 'suv', vehicleNumber: 'TN 29 ZZ 1002', vehicleModel: 'Innova' });
  assert.equal(v1.vehicleNumber, 'TN 29 ZZ 1001');
  assert.equal(v1.active, true);
  assert.equal(v1.driverId, null);
  assert.equal((await api('POST', '/api/admin/vehicles', { vehicleType: 'sedan', vehicleNumber: 'TN 29 ZZ 1001' }, admin.token)).status, 409, 'duplicate number');

  // A driver cannot be created without an allocated vehicle
  assert.equal((await api('POST', '/api/admin/drivers', { phone: '9000000092', name: 'No Car' }, admin.token)).status, 400);
  assert.equal((await api('POST', '/api/admin/drivers', { phone: '9000000092', name: 'No Car', vehicleId: 999999 }, admin.token)).status, 404);

  const a = await ok('POST', '/api/admin/drivers', { phone: '9000000092', name: 'Driver A', vehicleId: v1.id }, admin.token);
  assert.equal(a.vehicleId, v1.id);
  assert.equal(a.vehicleType, 'sedan');
  assert.equal(a.vehicleModel, 'Dzire');

  // One driver per vehicle
  const clash = await api('POST', '/api/admin/drivers', { phone: '9000000093', name: 'Driver B', vehicleId: v1.id }, admin.token);
  assert.equal(clash.status, 409);
  assert.match(clash.body.error, /already allocated to Driver A/);
  const free = await ok('GET', '/api/admin/vehicles?free=1', null, admin.token);
  assert.ok(free.some((v) => v.id === v2.id), 'unallocated vehicle is listed as free');
  assert.ok(!free.some((v) => v.id === v1.id), 'allocated vehicle is not free');

  // Editing a vehicle updates its driver's copy
  await ok('PATCH', `/api/admin/vehicles/${v1.id}`, { vehicleModel: 'Dzire ZXI' }, admin.token);
  assert.equal((await ok('GET', '/api/admin/drivers', null, admin.token)).find((x) => x.id === a.id).vehicleModel, 'Dzire ZXI');

  // A vehicle in use cannot be retired; moving the driver frees it
  assert.equal((await api('PATCH', `/api/admin/vehicles/${v1.id}`, { active: false }, admin.token)).status, 409);
  const moved = await ok('PATCH', `/api/admin/drivers/${a.id}`, { vehicleId: v2.id }, admin.token);
  assert.equal(moved.vehicleNumber, 'TN 29 ZZ 1002');
  assert.equal(moved.vehicleType, 'suv');
  await ok('PATCH', `/api/admin/vehicles/${v1.id}`, { active: false }, admin.token);
  const inactive = await api('POST', '/api/admin/drivers', { phone: '9000000094', name: 'Driver C', vehicleId: v1.id }, admin.token);
  assert.equal(inactive.status, 409);
  assert.match(inactive.body.error, /not active/);

  // An approved driver moved to a vehicle without documents has to be approved again
  const ready = await addVehicle(admin, { vehicleType: 'sedan', vehicleNumber: 'TN 29 ZZ 1003' });
  for (const kind of ['rc', 'insurance']) await uploadVehicleDoc(ready.id, kind, admin.token);
  const bare = await addVehicle(admin, { vehicleType: 'sedan', vehicleNumber: 'TN 29 ZZ 1004' });
  const e = await ok('POST', '/api/admin/drivers', { phone: '9000000095', name: 'Driver E', vehicleId: ready.id, licenceNo: 'L1', licenceExpiry: '2099-01-01' }, admin.token);
  for (const kind of ['photo', 'licence']) await uploadDoc(e.id, kind, admin.token);
  assert.equal((await ok('PATCH', `/api/admin/drivers/${e.id}`, { approved: true }, admin.token)).approved, true);
  const swapped = await ok('PATCH', `/api/admin/drivers/${e.id}`, { vehicleId: bare.id }, admin.token);
  assert.equal(swapped.approved, false, 'needs re-approval for a vehicle with no RC or insurance');
  assert.match((await api('PATCH', `/api/admin/drivers/${e.id}`, { approved: true }, admin.token)).body.error, /Upload the/);
});

test('a customer can share a live trip link that shows no private details and can be switched off', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const disp = await dispatcherFor(admin);
  const anbu = await addApprovedDriver(admin, { phone: '9000000081', name: 'Anbu Kumar', vehicleType: 'hatchback', vehicleNumber: 'TN 29 SH 0001', vehicleModel: 'Swift' });
  const driver = await loginWithOtp('9000000081');
  await ok('POST', '/api/driver/status', { online: true, lat: 12.129, lng: 78.157 }, driver.token);
  const cust = await loginWithOtp('9000000082', 'Priya Devi');
  const other = await loginWithOtp('9000000083', 'Someone Else');

  const ride = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'hatchback' }, cust.token);

  // Only the customer who owns the ride can share it
  assert.equal((await api('POST', `/api/rides/${ride.id}/share`, null, other.token)).status, 404);
  assert.equal((await api('POST', `/api/rides/${ride.id}/share`, null, driver.token)).status, 403);
  assert.equal((await api('POST', `/api/rides/${ride.id}/share`)).status, 401);

  const shared = await ok('POST', `/api/rides/${ride.id}/share`, null, cust.token);
  assert.match(shared.token, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(shared.path, `/t/${shared.token}`);
  const again = await ok('POST', `/api/rides/${ride.id}/share`, null, cust.token);
  assert.equal(again.token, shared.token, 'sharing twice gives the same link');

  // Public view: no login, nothing private
  // The office assigns it (other test drivers may be online and nearer, so dispatch is not left to chance)
  await ok('POST', `/api/admin/rides/${ride.id}/assign`, { driverId: anbu.id }, disp.token);
  await ok('POST', '/api/driver/location', { lat: 12.1285, lng: 78.1575 }, driver.token);
  const view = await api('GET', `/api/track/${shared.token}`);
  assert.equal(view.status, 200);
  assert.equal(view.body.status, 'assigned');
  assert.equal(view.body.riderName, 'Priya');
  assert.equal(view.body.driver.firstName, 'Anbu');
  assert.equal(view.body.driver.vehicleNumber, 'TN 29 SH 0001');
  assert.equal(view.body.driver.lat, 12.1285);
  const text = JSON.stringify(view.body);
  for (const secret of ['9000000081', '9000000082', ride.startOtp, 'fare', 'Kumar', 'Devi']) {
    assert.ok(!text.includes(secret), `public view must not contain ${secret}`);
  }
  assert.equal(view.body.driver.phone, undefined);

  // Bad and unknown tokens
  assert.equal((await api('GET', '/api/track/short')).status, 404);
  assert.equal((await api('GET', `/api/track/${'a'.repeat(24)}`)).status, 404);
  const page = await fetch(`${base}/t/${shared.token}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Follow this trip/);

  // The customer switches it off
  assert.equal((await api('POST', `/api/rides/${ride.id}/unshare`, null, other.token)).status, 404);
  await ok('POST', `/api/rides/${ride.id}/unshare`, null, cust.token);
  assert.equal((await api('GET', `/api/track/${shared.token}`)).status, 404);

  // A finished trip cannot be shared, and an old link closes after the linger window
  const second = await ok('POST', `/api/rides/${ride.id}/share`, null, cust.token);
  await ok('POST', `/api/driver/rides/${ride.id}/arrived`, null, driver.token);
  const full = await ok('GET', `/api/rides/${ride.id}`, null, cust.token);
  await ok('POST', `/api/driver/rides/${ride.id}/start`, { otp: full.startOtp }, driver.token);
  await ok('POST', `/api/driver/rides/${ride.id}/complete`, {}, driver.token);
  assert.equal((await api('GET', `/api/track/${second.token}`)).body.status, 'completed', 'link still works just after the trip');
  assert.equal((await api('POST', `/api/rides/${ride.id}/share`, null, cust.token)).status, 409);
  await db.query(`UPDATE rides SET completed_at = now() - interval '3 hours' WHERE id = $1`, [ride.id]);
  assert.equal((await api('GET', `/api/track/${second.token}`)).status, 404, 'link expires after the linger window');
});

test('a customer sees the places they chose recently, newest first, privately', async () => {
  const cat = await loginWithOtp('9000000111', 'Cat');
  const dan = await loginWithOtp('9000000112', 'Dan');
  assert.deepEqual(await ok('GET', '/api/me/recent', null, cat.token), []);
  for (let i = 1; i <= 12; i++) await ok('POST', '/api/me/recent', { address: `Stop ${i}`, lat: 12 + i / 100, lng: 78 }, cat.token);
  await ok('POST', '/api/me/recent', { address: 'Stop 3', lat: 12.5, lng: 78 }, cat.token); // chosen again: moves to the top, no duplicate
  const list = await ok('GET', '/api/me/recent', null, cat.token);
  assert.equal(list.length, 8, 'the list shows the latest eight');
  assert.equal(list[0].address, 'Stop 3');
  assert.equal(list.filter((p) => p.address === 'Stop 3').length, 1);
  assert.equal((await db.query('SELECT COUNT(*)::int n FROM recent_places WHERE user_id = $1', [cat.user.id])).rows[0].n, 10, 'only ten are kept');
  assert.deepEqual(await ok('GET', '/api/me/recent', null, dan.token), []);
  assert.equal((await api('GET', '/api/me/recent')).status, 401);
  assert.equal((await api('POST', '/api/me/recent', { address: '', lat: 12, lng: 78 }, cat.token)).status, 400);
});

test('a customer keeps saved places such as Home and Work, privately', async () => {
  const anu = await loginWithOtp('9000000101', 'Anu');
  const ben = await loginWithOtp('9000000102', 'Ben');
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });

  assert.deepEqual(await ok('GET', '/api/me/places', null, anu.token), []);
  assert.equal((await api('GET', '/api/me/places')).status, 401);
  assert.equal((await api('GET', '/api/me/places', null, admin.token)).status, 403);

  const home = { address: '12 Main Road, Dharmapuri', lat: 12.13, lng: 78.16 };
  const saved = await ok('PUT', '/api/me/places/Home', home, anu.token);
  assert.deepEqual(saved, { label: 'Home', ...home });
  await ok('PUT', '/api/me/places/Work', { address: 'Collector Office', lat: 12.15, lng: 78.17 }, anu.token);

  // Setting a label again replaces it, it does not add a second one
  await ok('PUT', '/api/me/places/Home', { address: 'New Home Street', lat: 12.131, lng: 78.161 }, anu.token);
  const list = await ok('GET', '/api/me/places', null, anu.token);
  assert.deepEqual(list.map((p) => p.label), ['Home', 'Work']);
  assert.equal(list[0].address, 'New Home Street');

  // Private to the customer
  assert.deepEqual(await ok('GET', '/api/me/places', null, ben.token), []);
  await ok('DELETE', '/api/me/places/Home', null, ben.token); // nothing of Ben's to delete, and Anu's is untouched
  assert.equal((await ok('GET', '/api/me/places', null, anu.token)).length, 2);

  // Validation and the limit
  assert.equal((await api('PUT', '/api/me/places/Home', { address: '', lat: 12, lng: 78 }, anu.token)).status, 400);
  assert.equal((await api('PUT', '/api/me/places/Home', { address: 'x', lat: 999, lng: 78 }, anu.token)).status, 400);
  for (let i = 1; i <= 6; i++) await ok('PUT', `/api/me/places/Spot${i}`, { address: `Spot ${i}`, lat: 12 + i / 100, lng: 78 }, anu.token);
  const over = await api('PUT', '/api/me/places/OneTooMany', { address: 'x', lat: 12, lng: 78 }, anu.token);
  assert.equal(over.status, 409);
  await ok('PUT', '/api/me/places/Spot1', { address: 'Spot 1 moved', lat: 12.5, lng: 78 }, anu.token); // replacing still works at the limit

  await ok('DELETE', '/api/me/places/Work', null, anu.token);
  assert.ok(!(await ok('GET', '/api/me/places', null, anu.token)).some((p) => p.label === 'Work'));
});

test('trip OTP locks after wrong tries, extra charges are capped, a driver is never offered two rides at once', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const disp = await dispatcherFor(admin);
  const kumar = await addApprovedDriver(admin, { phone: '9000000041', name: 'Kumar', vehicleType: 'sedan', vehicleNumber: 'TN 29 GH 4321' });
  const driver = await loginWithOtp('9000000041');
  await ok('POST', '/api/driver/status', { online: true, lat: 12.129, lng: 78.157 }, driver.token);
  const c1 = await loginWithOtp('9000000042', 'First');
  const c2 = await loginWithOtp('9000000043', 'Second');

  const dSock = await connect(driver.token);
  const offers = [];
  dSock.on('ride:offer', (o) => offers.push(o.ride.id));

  const ride1 = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'sedan' }, c1.token);
  const ride2 = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'sedan' }, c2.token);
  await new Promise((r) => setTimeout(r, 800));
  assert.deepEqual(offers, [ride1.id], 'the only driver is offered one ride, not both');

  await ok('POST', `/api/driver/rides/${ride1.id}/accept`, null, driver.token);
  const bad = ride1.startOtp === '0000' ? '1111' : '0000';
  const start = (otp) => api('POST', `/api/driver/rides/${ride1.id}/start`, { otp }, driver.token);
  for (let i = 1; i < 5; i++) assert.equal((await start(bad)).status, 400);
  assert.equal((await start(bad)).status, 423, 'locked on the 5th wrong code');
  assert.equal((await start(ride1.startOtp)).status, 423, 'even the right code is refused once locked');

  // The dispatcher can hand it back to the driver, which gives a fresh set of tries
  await ok('POST', `/api/admin/rides/${ride1.id}/assign`, { driverId: kumar.id }, disp.token);
  await ok('POST', `/api/driver/rides/${ride1.id}/start`, { otp: ride1.startOtp }, driver.token);

  const tooMuch = await api('POST', `/api/driver/rides/${ride1.id}/complete`, { extraCharges: 5000 }, driver.token);
  assert.equal(tooMuch.status, 400);
  assert.equal(tooMuch.body.error, 'Toll and parking can be at most ₹2000. Please call the office if it was more.');
  const done = await ok('POST', `/api/driver/rides/${ride1.id}/complete`, { extraCharges: 40, waitingMin: 3 }, driver.token);
  assert.equal(done.extraCharges, 40);
  assert.equal(done.waitingMin, 3);
  assert.equal(done.otpAttempts, undefined, 'attempt count is not shown to the driver');
  assert.ok(ride2.id);
});

test('push notifications: offer rings the driver, updates reach the customer, dead tokens are dropped', async () => {
  const push = require('../src/services/push');
  const sent = [];
  push.setMessaging({
    async sendEachForMulticast(msg) {
      sent.push(msg);
      return {
        responses: msg.tokens.map((t) =>
          t.startsWith('dead') ? { success: false, error: { code: 'messaging/registration-token-not-registered' } } : { success: true }
        ),
      };
    },
  });
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const disp = await dispatcherFor(admin);
  await addApprovedDriver(admin, { phone: '9000000051', name: 'Hari', vehicleType: 'suv', vehicleNumber: 'TN 29 JK 1111' });
  const driver = await loginWithOtp('9000000051');
  await ok('POST', '/api/driver/status', { online: true, lat: 12.129, lng: 78.157 }, driver.token);
  const cust = await loginWithOtp('9000000052', 'Push Customer');
  const DTOKEN = 'driver-device-token-0000000001';
  const CTOKEN = 'customer-device-token-000000001';
  await ok('POST', '/api/me/push-token', { token: DTOKEN }, driver.token);
  await ok('POST', '/api/me/push-token', { token: 'dead-device-token-00000000000001' }, driver.token);
  await ok('POST', '/api/me/push-token', { token: CTOKEN }, cust.token);
  assert.equal((await api('POST', '/api/me/push-token', { token: 'x' }, cust.token)).status, 400);
  assert.equal((await api('POST', '/api/me/push-token', { token: DTOKEN })).status, 401);

  const ride = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'suv' }, cust.token);
  await new Promise((r) => setTimeout(r, 400));
  const offerMsg = sent.find((m) => m.tokens.includes(DTOKEN) && m.data.type === 'offer');
  assert.ok(offerMsg, 'driver was pushed the offer');
  assert.equal(offerMsg.data.rideId, String(ride.id));
  assert.equal(offerMsg.notification.title, 'புதிய பயணம்', 'accounts default to Tamil (schema.sql)');
  assert.equal(offerMsg.android.priority, 'high');
  assert.equal(offerMsg.android.ttl, 8000, 'the nearest (here, only) driver gets the shorter priority-window push first');
  assert.equal(offerMsg.android.notification.channelId, 'offers');
  const left = (await db.query('SELECT token FROM push_tokens WHERE user_id = (SELECT id FROM users WHERE phone = $1)', ['9000000051'])).rows;
  assert.deepEqual(left.map((r) => r.token), [DTOKEN], 'dead token removed');

  // A phone opened from the notification can fetch the offer it missed
  const pending = await ok('GET', '/api/driver/offer', null, driver.token);
  assert.equal(pending.ride.id, ride.id);
  assert.equal(pending.ride.startOtp, undefined);
  assert.ok(pending.expiresInSec > 0 && pending.expiresInSec <= 20);
  assert.equal((await api('GET', '/api/driver/offer', null, cust.token)).status, 403);

  await ok('POST', `/api/driver/rides/${ride.id}/accept`, null, driver.token);
  assert.equal(await ok('GET', '/api/driver/offer', null, driver.token), null);
  await ok('POST', `/api/driver/rides/${ride.id}/arrived`, null, driver.token);
  await new Promise((r) => setTimeout(r, 300));
  const custTitles = sent.filter((m) => m.tokens.includes(CTOKEN)).map((m) => m.notification.title);
  assert.deepEqual(custTitles, ['ஓட்டுநர் வந்து கொண்டிருக்கிறார்', 'ஓட்டுநர் வந்துவிட்டார்'], 'customer is Tamil by default too');
  const arrivedBody = sent.find((m) => m.tokens.includes(CTOKEN) && m.notification.title === 'ஓட்டுநர் வந்துவிட்டார்').notification.body;
  assert.equal(arrivedBody, `பயண OTP: ${ride.startOtp}`);

  // A driver who picks English in the app gets English pushes; a customer who never touched the setting stays Tamil.
  await ok('PATCH', '/api/me', { language: 'en' }, driver.token);
  sent.length = 0;
  await ok('POST', `/api/admin/rides/${ride.id}/cancel`, { reason: 'Duplicate booking' }, disp.token);
  await new Promise((r) => setTimeout(r, 300));
  const driverCancel = sent.find((m) => m.tokens.includes(DTOKEN));
  const custCancel = sent.find((m) => m.tokens.includes(CTOKEN));
  assert.equal(driverCancel.notification.title, 'Ride cancelled');
  assert.equal(driverCancel.notification.body, 'Duplicate booking', 'a driver-facing free-text reason is sent as-is');
  assert.equal(custCancel.notification.title, 'பயணம் ரத்து செய்யப்பட்டது');
  assert.equal(custCancel.notification.body, 'உங்கள் பயணத்தை அலுவலகம் ரத்து செய்தது.');

  push.setMessaging(null);
  const ride2 = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'suv' }, cust.token);
  await ok('POST', `/api/rides/${ride2.id}/cancel`, {}, cust.token); // no Firebase configured: still works
});

test('a driver who cancels too many assigned rides in a day is suspended', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const disp = await dispatcherFor(admin);
  const d = await addApprovedDriver(admin, { phone: '9000000061', name: 'Flaky', vehicleType: 'sedan', vehicleNumber: 'TN 29 LM 2222' });
  const driver = await loginWithOtp('9000000061');
  await ok('POST', '/api/driver/status', { online: true, lat: 12.129, lng: 78.157 }, driver.token);

  // Three assigned rides, cancelled by the driver each time: DRIVER_CANCEL_LIMIT_PER_DAY defaults to 3.
  for (let i = 0; i < 3; i++) {
    const cust = await loginWithOtp(`900000007${i}`, `Flaky Customer ${i}`);
    const ride = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'sedan' }, cust.token);
    await ok('POST', `/api/admin/rides/${ride.id}/assign`, { driverId: d.id }, disp.token);
    if (i < 2) {
      await ok('POST', `/api/rides/${ride.id}/cancel`, {}, driver.token);
    } else {
      // The 3rd cancel crosses the limit: it still succeeds (the ride goes back to the queue),
      // but the driver comes out of it suspended.
      const cancelled = await ok('POST', `/api/rides/${ride.id}/cancel`, {}, driver.token);
      assert.equal(cancelled.status, 'requested');
    }
  }

  const rows = await ok('GET', '/api/admin/drivers', null, admin.token);
  const flaky = rows.find((x) => x.id === d.id);
  assert.equal(flaky.approved, false, 'suspended after the 3rd cancellation');
  assert.equal(flaky.status, 'offline');
  assert.equal(flaky.cancelsToday, 3);

  const events = await ok('GET', `/api/admin/drivers/${d.id}/events`, null, admin.token);
  assert.equal(events[0].action, 'suspended');
  assert.match(events[0].note, /3 cancelled rides today/);

  // Suspended, so the driver is locked out just like a newly added one
  assert.equal((await api('POST', '/api/driver/status', { online: true }, driver.token)).status, 403);

  // Re-approving resets nothing about the count (still 3 today), but lets them back online
  await ok('PATCH', `/api/admin/drivers/${d.id}`, { approved: true }, admin.token);
  await ok('POST', '/api/driver/status', { online: true, lat: 12.13, lng: 78.16 }, driver.token);
});

test('the customer and driver apps only let their own kind of account in', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const login = async (phone, app) => {
    const { devOtp } = await ok('POST', '/api/auth/send-otp', { phone });
    return api('POST', '/api/auth/verify-otp', { phone, otp: devOtp, app });
  };

  // An unknown number cannot become a driver, and is not created as a customer by the driver app.
  const stranger = await login('9000000771', 'driver');
  assert.equal(stranger.status, 403);
  assert.match(stranger.body.error, /not registered as a driver/);
  const { rows } = await db.query(`SELECT 1 FROM users WHERE phone = '9000000771'`);
  assert.equal(rows.length, 0);

  // A customer number is refused by the driver app but works in the customer app.
  assert.equal((await login('9000000772', 'customer')).status, 200);
  assert.equal((await login('9000000772', 'driver')).status, 403);

  // A driver number works in the driver app and is refused by the customer app.
  const d = await addApprovedDriver(admin, { phone: '9000000773', name: 'App Split Driver', vehicleType: 'sedan', vehicleNumber: 'TN29SP0001' });
  assert.equal((await login(String(d.phone), 'driver')).status, 200);
  const wrongApp = await login(String(d.phone), 'customer');
  assert.equal(wrongApp.status, 403);
  assert.match(wrongApp.body.error, /Driver app/);
});

test('only the admin makes the first approve or reject decision on a new driver', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const v = await addVehicle(admin, { vehicleType: 'sedan', vehicleNumber: 'TN29RJ0001' });
  const d = await ok('POST', '/api/admin/drivers', { phone: '9000000781', name: 'New Applicant', vehicleId: v.id }, admin.token);
  assert.equal(d.reviewStatus, 'pending');
  const driver = await loginWithOtp('9000000781');

  // Neither a driver nor a customer can decide anything.
  assert.equal((await api('PATCH', `/api/admin/drivers/${d.id}`, { approved: true }, driver.token)).status, 403);
  assert.equal((await api('PATCH', `/api/admin/drivers/${d.id}`, { rejected: true }, driver.token)).status, 403);

  // The first review: the admin rejects with a reason.
  const rejected = await ok('PATCH', `/api/admin/drivers/${d.id}`, { rejected: true, rejectReason: 'Licence photo is not clear' }, admin.token);
  assert.equal(rejected.reviewStatus, 'rejected');
  assert.equal(rejected.approved, false);
  assert.equal(rejected.rejectReason, 'Licence photo is not clear');
  const me = await ok('GET', '/api/me', null, driver.token);
  assert.equal(me.driver.rejected, true);
  assert.equal(me.driver.rejectReason, 'Licence photo is not clear');
  const online = await api('POST', '/api/driver/status', { online: true }, driver.token);
  assert.equal(online.status, 403);
  assert.match(online.body.error, /not accepted/);
  const events = await ok('GET', `/api/admin/drivers/${d.id}/events`, null, admin.token);
  assert.equal(events[0].action, 'rejected');

  // The admin can change their mind: approving clears the rejection once everything is in order.
  for (const kind of ['rc', 'insurance']) assert.equal((await uploadVehicleDoc(v.id, kind, admin.token)).status, 200);
  for (const kind of ['photo', 'licence']) assert.equal((await uploadDoc(d.id, kind, admin.token)).status, 200);
  const approved = await ok('PATCH', `/api/admin/drivers/${d.id}`, { approved: true, licenceNo: DOC_FIELDS.licenceNo, licenceExpiry: DOC_FIELDS.licenceExpiry }, admin.token);
  assert.equal(approved.reviewStatus, 'approved');
  assert.equal(approved.rejectReason, null);

  // Once approved, "reject" is no longer available: they are suspended instead.
  const again = await api('PATCH', `/api/admin/drivers/${d.id}`, { rejected: true }, admin.token);
  assert.equal(again.status, 409);
  const suspended = await ok('PATCH', `/api/admin/drivers/${d.id}`, { approved: false }, admin.token);
  assert.equal(suspended.reviewStatus, 'suspended');
});

test('a waiting customer can see free drivers nearby and ask one of them directly', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  // Earlier tests can leave a ride still looking for a driver; its late offer would hold the drivers made here.
  const disp = await dispatcherFor(admin);
  for (const r of await ok('GET', '/api/admin/rides?status=requested', null, admin.token)) await api('POST', `/api/admin/rides/${r.id}/cancel`, {}, disp.token);
  const near = await addApprovedDriver(admin, { phone: '9000000791', name: 'Karthik Raj', vehicleType: 'sedan', vehicleNumber: 'TN29PK0001', vehicleModel: 'Dzire' });
  const far = await addApprovedDriver(admin, { phone: '9000000792', name: 'Murugan Selvam', vehicleType: 'sedan', vehicleNumber: 'TN29PK0002', vehicleModel: 'Etios' });
  const dNear = await loginWithOtp('9000000791');
  const dFar = await loginWithOtp('9000000792');
  await ok('POST', '/api/driver/status', { online: true, lat: 12.1285, lng: 78.158 }, dNear.token);
  await ok('POST', '/api/driver/status', { online: true, lat: 12.15, lng: 78.17 }, dFar.token);
  const farSocket = await connect(dFar.token);

  const cust = await loginWithOtp('9000000793', 'Choosy Customer');
  const other = await loginWithOtp('9000000794', 'Someone Else');
  const ride = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP }, cust.token);

  // The list shows what is needed to choose, nearest first, and nothing private.
  // (Drivers left online by earlier tests may appear too, so look only at the two created here.)
  const all = await ok('GET', `/api/rides/${ride.id}/drivers`, null, cust.token);
  const list = all.filter((d) => [near.id, far.id].includes(d.id));
  assert.deepEqual(list.map((d) => d.id), [near.id, far.id]);
  assert.deepEqual(all.map((d) => d.km), [...all.map((d) => d.km)].sort((x, y) => x - y), 'nearest first');
  assert.equal(list[0].firstName, 'Karthik');
  assert.equal(list[0].vehicleModel, 'Dzire');
  assert.equal(list[0].hasPhoto, true);
  assert.ok(list[0].fare > 0 && list[0].etaMin >= 1 && list[0].km < list[1].km);
  for (const d of list) {
    for (const secret of ['phone', 'name', 'vehicleNumber', 'lat', 'lng']) assert.equal(d[secret], undefined, `${secret} must not be shown`);
  }

  // Only the ride's own customer can see or use any of it.
  assert.equal((await api('GET', `/api/rides/${ride.id}/drivers`, null, other.token)).status, 404);
  assert.equal((await api('POST', `/api/rides/${ride.id}/request-driver`, { driverId: far.id }, other.token)).status, 404);
  assert.equal((await api('GET', `/api/rides/${ride.id}/drivers`, null, dNear.token)).status, 403);

  // The photo is served for a suggested driver, and for nobody else.
  const photo = await fetch(`${base}/api/rides/${ride.id}/drivers/${far.id}/photo`, { headers: { Authorization: `Bearer ${cust.token}` } });
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.equal((await fetch(`${base}/api/rides/${ride.id}/drivers/${far.id}/photo`, { headers: { Authorization: `Bearer ${other.token}` } })).status, 404);

  // The customer picks the farther driver: only they are asked, and accepting gives them the ride.
  const offered = waitFor(farSocket, 'ride:offer');
  const req = await ok('POST', `/api/rides/${ride.id}/request-driver`, { driverId: far.id }, cust.token);
  assert.equal(req.driverId, far.id);
  const farOffer = (await offered).ride;
  assert.equal(farOffer.id, ride.id);
  assert.equal(farOffer.fareEstimate, list[1].fare, 'the offer shows the fare for this own vehicle of the driver');
  const accepted = await ok('POST', `/api/driver/rides/${ride.id}/accept`, {}, dFar.token);
  assert.equal(accepted.fareEstimate, farOffer.fareEstimate, 'accepting does not change the fare');
  assert.equal(accepted.status, 'assigned');
  assert.equal(accepted.driverId, far.id);

  // Once assigned the ride is no longer looking for a driver.
  assert.deepEqual(await ok('GET', `/api/rides/${ride.id}/drivers`, null, cust.token), []);
  assert.equal((await api('POST', `/api/rides/${ride.id}/request-driver`, { driverId: near.id }, cust.token)).status, 409);
});

test('a new driver registers in the app, uploads their own documents, and the manager decides', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const adminSocket = await connect(admin.token);
  const otpFor = async (phone) => (await ok('POST', '/api/auth/send-otp', { phone })).devOtp;
  const verify = async (phone, extra = {}) => api('POST', '/api/auth/verify-otp', { phone, otp: await otpFor(phone), app: 'driver', ...extra });
  const putDoc = (token, kind, body = JPEG) =>
    fetch(`${base}/api/driver/documents/${kind}`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${token}` }, body });

  // Without registering, an unknown number is still refused. Registering needs a name.
  assert.equal((await verify('9000000811')).status, 403);
  assert.equal((await verify('9000000811', { register: true })).status, 400);
  const reg = await verify('9000000811', { register: true, name: 'Ravi Kumar' });
  assert.equal(reg.status, 200);
  assert.equal(reg.body.user.role, 'driver');
  assert.equal(reg.body.user.driver.approved, false);
  const token = reg.body.token;

  // A customer's number cannot be turned into a driver by registering.
  await loginWithOtp('9000000812', 'Just A Customer');
  assert.equal((await verify('9000000812', { register: true, name: 'Nope' })).status, 403);

  // The manager sees the applicant straight away, with no vehicle yet.
  const listed = (await ok('GET', '/api/admin/drivers', null, admin.token)).find((d) => d.phone === '9000000811');
  assert.equal(listed.reviewStatus, 'pending');
  assert.equal(listed.vehicleId, null);
  assert.equal(listed.submittedAt, null);

  // Cannot send an incomplete application, and cannot go online.
  const early = await api('POST', '/api/driver/application/submit', {}, token);
  assert.equal(early.status, 409);
  assert.match(early.body.error, /your photo/);
  assert.equal((await api('POST', '/api/driver/status', { online: true }, token)).status, 403);

  // Fill it in. Only the driver's own documents (photo, licence) can be uploaded here.
  assert.equal((await putDoc(token, 'rc')).status, 400);
  assert.equal((await putDoc(token, 'photo')).status, 200);
  assert.equal((await putDoc(token, 'licence')).status, 200);
  assert.equal((await api('PATCH', '/api/driver/application', { licenceNo: 'TN2920200001', licenceExpiry: '2001-01-01' }, token)).status, 200);
  const expired = await api('POST', '/api/driver/application/submit', {}, token);
  assert.equal(expired.status, 409);
  assert.match(expired.body.error, /expired/);
  await ok('PATCH', '/api/driver/application', { licenceNo: 'TN2920200001', licenceExpiry: '2099-12-31' }, token);

  const told = waitFor(adminSocket, 'driver:applied');
  const submitted = await ok('POST', '/api/driver/application/submit', {}, token);
  assert.ok(submitted.submittedAt);
  assert.deepEqual([...submitted.documents].sort(), ['licence', 'photo']);
  assert.equal((await told).name, 'Ravi Kumar');

  // The manager can open what the driver uploaded, allocates a company vehicle, then approves.
  const d = (await ok('GET', '/api/admin/drivers', null, admin.token)).find((x) => x.phone === '9000000811');
  assert.ok(d.submittedAt);
  const seen = await fetch(`${base}/api/admin/drivers/${d.id}/documents/photo`, { headers: { Authorization: `Bearer ${admin.token}` } });
  assert.equal(seen.status, 200);
  const noVehicle = await api('PATCH', `/api/admin/drivers/${d.id}`, { approved: true }, admin.token);
  assert.equal(noVehicle.status, 409);
  assert.match(noVehicle.body.error, /vehicle/i);
  const v = await addVehicle(admin, { vehicleType: 'sedan', vehicleNumber: 'TN29RG0001' });
  for (const kind of ['rc', 'insurance']) assert.equal((await uploadVehicleDoc(v.id, kind, admin.token)).status, 200);
  await ok('PATCH', `/api/admin/drivers/${d.id}`, { vehicleId: v.id }, admin.token);
  const approved = await ok('PATCH', `/api/admin/drivers/${d.id}`, { approved: true }, admin.token);
  assert.equal(approved.reviewStatus, 'approved');
  await ok('POST', '/api/driver/status', { online: true, lat: 12.13, lng: 78.16 }, token);

  // Once approved, the driver can no longer change their own documents or details.
  assert.equal((await putDoc(token, 'photo')).status, 409);
  assert.equal((await api('PATCH', '/api/driver/application', { licenceNo: 'TN2920200002', licenceExpiry: '2099-12-31' }, token)).status, 409);

  // A rejected applicant can fix things and send the application again: they return to the pending list.
  const reg2 = await verify('9000000813', { register: true, name: 'Second Applicant' });
  const t2 = reg2.body.token;
  assert.equal((await putDoc(t2, 'photo')).status, 200);
  assert.equal((await putDoc(t2, 'licence')).status, 200);
  await ok('PATCH', '/api/driver/application', { licenceNo: 'TN2920200003', licenceExpiry: '2099-12-31' }, t2);
  await ok('POST', '/api/driver/application/submit', {}, t2);
  const d2 = (await ok('GET', '/api/admin/drivers', null, admin.token)).find((x) => x.phone === '9000000813');
  assert.equal((await ok('PATCH', `/api/admin/drivers/${d2.id}`, { rejected: true, rejectReason: 'Photo is blurred' }, admin.token)).reviewStatus, 'rejected');
  assert.equal((await ok('GET', '/api/driver/application', null, t2)).rejectReason, 'Photo is blurred');
  assert.equal((await putDoc(t2, 'photo')).status, 200);
  const again = await ok('POST', '/api/driver/application/submit', {}, t2);
  assert.equal(again.reviewStatus, 'pending');
  assert.equal(again.rejectReason, null);

  // Upgrading a server that has applicants with no vehicle yet must not fail (the migration runs on every upgrade).
  const migrate = path.join(__dirname, '../src/migrate.js');
  assert.doesNotThrow(() => execFileSync('node', [migrate], { env: process.env, stdio: 'pipe' }));
});

test('the manager (admin) and the dispatcher each do only their own job', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const disp = await dispatcherFor(admin);
  const cust = await loginWithOtp('9000000995', 'Role Check Customer');
  const booking = { customerPhone: '9000000996', customerName: 'Caller', pickup: PICKUP, drop: DROP, autoDispatch: false };

  // The dispatcher books, assigns and cancels. The manager cannot do any of it, not even through the shared cancel route.
  const phoneRide = await ok('POST', '/api/admin/rides', booking, disp.token);
  assert.equal(phoneRide.source, 'phone');
  assert.equal((await api('POST', '/api/admin/rides', booking, admin.token)).status, 403);
  assert.equal((await api('POST', '/api/admin/estimate', { pickup: PICKUP, drop: DROP }, admin.token)).status, 403);
  assert.equal((await api('POST', `/api/admin/rides/${phoneRide.id}/assign`, { driverId: 1 }, admin.token)).status, 403);
  assert.equal((await api('POST', `/api/admin/rides/${phoneRide.id}/cancel`, {}, admin.token)).status, 403);
  assert.equal((await api('PATCH', `/api/admin/rides/${phoneRide.id}`, { notes: 'x' }, admin.token)).status, 403);
  const appRide = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'sedan' }, cust.token);
  const viaShared = await api('POST', `/api/rides/${appRide.id}/cancel`, {}, admin.token);
  assert.equal(viaShared.status, 403);
  assert.match(viaShared.body.error, /manager cannot cancel/);
  await ok('POST', `/api/admin/rides/${phoneRide.id}/cancel`, { reason: 'Role test' }, disp.token);
  await ok('POST', `/api/admin/rides/${appRide.id}/cancel`, { reason: 'Role test' }, disp.token);

  // The admin keeps the fleet, the drivers' approval, fares, reports and the dispatchers. The dispatcher cannot touch them.
  for (const [method, url, body] of [
    ['GET', '/api/admin/vehicles'], ['POST', '/api/admin/vehicles', { vehicleType: 'sedan', vehicleNumber: 'TN29RL0001' }],
    ['PATCH', '/api/admin/drivers/1', { approved: true }], ['GET', '/api/admin/drivers/1/events'],
    ['GET', '/api/admin/fares'], ['PUT', '/api/admin/fares/sedan', {}], ['GET', '/api/admin/reports'],
    ['GET', '/api/admin/dispatchers'], ['POST', '/api/admin/dispatchers', { phone: '9000000997', name: 'Sneaky', password: 'sneaky-pass-1' }],
  ]) {
    assert.equal((await api(method, url, body, disp.token)).status, 403, `dispatcher must not ${method} ${url}`);
  }
  assert.equal((await api('GET', '/api/admin/vehicles', null, admin.token)).status, 200);
  assert.equal((await api('GET', '/api/admin/reports', null, admin.token)).status, 200);

  // Both can look at the day.
  for (const who of [admin, disp]) {
    for (const url of ['/api/admin/dashboard', '/api/admin/rides', '/api/admin/drivers', '/api/admin/customers']) {
      assert.equal((await api('GET', url, null, who.token)).status, 200, `${who.user.role} should see ${url}`);
    }
  }

  // Customers and drivers cannot reach any of it.
  assert.equal((await api('GET', '/api/admin/dispatchers', null, cust.token)).status, 403);

  // Dispatchers only sign in on the office computer: the driver app is closed to them, and open to the admin.
  const asDriverApp = (phone, password) => api('POST', '/api/auth/admin-login', { phone, password, app: 'driver' });
  const refused = await asDriverApp('9000000990', 'dispatch-pass-1');
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /office computer/);
  assert.equal((await asDriverApp('9000000001', 'admin-pass-1')).status, 200);
  assert.equal((await api('POST', '/api/auth/admin-login', { phone: '9000000990', password: 'dispatch-pass-1' })).status, 200);

  // The admin switches a dispatcher off, which locks them out at once, and on again.
  const list = await ok('GET', '/api/admin/dispatchers', null, admin.token);
  const me = list.find((d) => d.phone === '9000000990');
  assert.equal(me.isActive, true);
  assert.equal((await ok('PATCH', `/api/admin/dispatchers/${me.id}`, { isActive: false }, admin.token)).isActive, false);
  assert.equal((await api('GET', '/api/admin/dashboard', null, disp.token)).status, 401);
  assert.equal((await api('POST', '/api/auth/admin-login', { phone: '9000000990', password: 'dispatch-pass-1' })).status, 401);
  await ok('PATCH', `/api/admin/dispatchers/${me.id}`, { isActive: true, password: 'dispatch-pass-2' }, admin.token);
  assert.equal((await api('POST', '/api/auth/admin-login', { phone: '9000000990', password: 'dispatch-pass-1' })).status, 401, 'old password no longer works');
  assert.equal((await api('POST', '/api/auth/admin-login', { phone: '9000000990', password: 'dispatch-pass-2' })).status, 200);
  await ok('PATCH', `/api/admin/dispatchers/${me.id}`, { password: 'dispatch-pass-1' }, admin.token);

  // A short password or a number already in use is refused.
  assert.equal((await api('POST', '/api/admin/dispatchers', { phone: '9000000998', name: 'Short', password: 'abc' }, admin.token)).status, 400);
  assert.equal((await api('POST', '/api/admin/dispatchers', { phone: '9000000990', name: 'Again', password: 'another-pass-1' }, admin.token)).status, 409);
});

test('a customer or a driver can delete their own account; the trips stay, without names or numbers', async () => {
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const disp = await dispatcherFor(admin);
  const askOtp = async (phone) => (await ok('POST', '/api/auth/delete-account/send-otp', { phone })).devOtp;
  const remove = (phone, otp) => api('POST', '/api/auth/delete-account', { phone, otp });

  // Unknown numbers and office numbers get the same quiet answer and no code, so this cannot reveal who has an account.
  assert.equal(await askOtp('9000000899'), undefined);
  assert.equal(await askOtp('9000000001'), undefined);
  assert.equal((await remove('9000000001', '123456')).status, 400);
  assert.equal((await db.query(`SELECT is_active FROM users WHERE phone = '9000000001'`)).rows[0].is_active, true, 'the admin is untouched');

  // --- a customer with a saved place, a push token and a ride
  const cust = await loginWithOtp('9000000841', 'Leaving Customer');
  await ok('PUT', '/api/me/places/Home', { address: 'My house', lat: 12.13, lng: 78.16 }, cust.token);
  await ok('POST', '/api/me/recent', { address: 'Recent spot', lat: 12.2, lng: 78.2 }, cust.token);
  await ok('POST', '/api/me/push-token', { token: 'x'.repeat(40) }, cust.token);
  const ride = await ok('POST', '/api/rides', { pickup: PICKUP, drop: DROP, vehicleType: 'sedan' }, cust.token);

  // A ride in progress blocks it, and the account is still there afterwards.
  assert.equal((await remove('9000000841', await askOtp('9000000841'))).status, 409);
  assert.equal((await api('GET', '/api/me', null, cust.token)).status, 200);

  await ok('POST', `/api/admin/rides/${ride.id}/cancel`, { reason: 'leaving' }, disp.token);
  await db.query(`DELETE FROM otps WHERE phone = '9000000841'`); // stands in for the 30 s wait before a new code
  const code = await askOtp('9000000841');
  assert.equal((await remove('9000000841', code === '000000' ? '111111' : '000000')).status, 400, 'a wrong code is refused');
  assert.equal((await remove('9000000841', code)).status, 200);

  assert.equal((await db.query('SELECT 1 FROM recent_places WHERE user_id = $1', [cust.user.id])).rowCount, 0, 'recent places are removed');
  // Signed out everywhere; personal details gone; the trip stays without them.
  assert.equal((await api('GET', '/api/me', null, cust.token)).status, 401);
  const trip = (await db.query('SELECT customer_name, customer_phone, notes, share_token, status, fare_estimate FROM rides WHERE id = $1', [ride.id])).rows[0];
  assert.equal(trip.customer_name, 'Deleted user');
  assert.equal(trip.customer_phone, 'deleted');
  assert.equal(trip.notes, null);
  assert.equal(trip.status, 'cancelled');
  assert.ok(Number(trip.fare_estimate) > 0, 'the fare is kept for the accounts');
  assert.equal((await db.query('SELECT 1 FROM saved_places WHERE user_id = $1', [cust.user.id])).rowCount, 0);
  assert.equal((await db.query('SELECT 1 FROM push_tokens WHERE user_id = $1', [cust.user.id])).rowCount, 0);
  const left = (await db.query('SELECT phone, name, is_active FROM users WHERE id = $1', [cust.user.id])).rows[0];
  assert.deepEqual(left, { phone: `deleted-${cust.user.id}`, name: 'Deleted user', is_active: false });
  const again = await loginWithOtp('9000000841', 'Back Again'); // the number is free to sign up again, as a new person
  assert.notEqual(again.user.id, cust.user.id);

  // --- an approved driver with documents and a vehicle
  const d = await addApprovedDriver(admin, { phone: '9000000842', name: 'Leaving Driver', vehicleType: 'sedan', vehicleNumber: 'TN29DL0001' });
  const driver = await loginWithOtp('9000000842');
  await ok('POST', '/api/driver/status', { online: true, lat: 12.13, lng: 78.16 }, driver.token);
  assert.equal((await remove('9000000842', await askOtp('9000000842'))).status, 200);
  assert.equal((await api('GET', '/api/me', null, driver.token)).status, 401);
  assert.equal((await db.query('SELECT 1 FROM drivers WHERE user_id = $1', [d.id])).rowCount, 0);
  assert.equal((await db.query('SELECT 1 FROM driver_documents WHERE driver_id = $1', [d.id])).rowCount, 0);
  const free = await ok('GET', '/api/admin/vehicles?free=1', null, admin.token);
  assert.ok(free.some((v) => v.vehicleNumber === 'TN29DL0001'), 'the vehicle is free again');
  assert.ok(!(await ok('GET', '/api/admin/drivers', null, admin.token)).some((x) => x.id === d.id), 'gone from the manager\'s list');

  // The public page that the Play Store links to.
  const page = await fetch(`${base}/delete-account/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Delete your account/);
});

test('error messages come back in Tamil only when the app asks for Tamil', async () => {
  const phone = '9000000881';
  await ok('POST', '/api/auth/send-otp', { phone });
  const ask = (lang) =>
    fetch(`${base}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(lang ? { 'Accept-Language': lang } : {}) },
      body: JSON.stringify({ phone, otp: '000001' }),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const en = await ask();
  assert.equal(en.status, 400);
  assert.equal(en.body.error, 'Wrong OTP');
  assert.equal((await ask('en-IN')).body.error, 'Wrong OTP');
  assert.equal((await ask('ta')).body.error, 'தவறான OTP');
  assert.equal((await ask('ta-IN,ta;q=0.9')).body.error, 'தவறான OTP');
});

test('the privacy page shows the contact details from the server settings, escaped, and none from the code', async () => {
  const cfg = require('../src/config');
  const get = async () => (await fetch(`${base}/privacy/`)).text();
  const saved = { ...cfg.contact };
  try {
    Object.assign(cfg.contact, { email: 'help@example.test', phone: '9000000000', address: 'Test Street <b>1</b>' });
    const page = await get();
    assert.match(page, /help@example\.test/);
    assert.match(page, /9000000000/);
    assert.match(page, /Test Street &lt;b&gt;1&lt;\/b&gt;/, 'values are escaped');
    assert.doesNotMatch(page, /\{\{CONTACT_/, 'no placeholder is left showing');
    Object.assign(cfg.contact, { email: '', phone: '', address: '' });
    assert.doesNotMatch(await get(), /\{\{CONTACT_/, 'unset values still give a readable page');
  } finally {
    Object.assign(cfg.contact, saved);
  }
  const raw = fs.readFileSync(path.join(__dirname, '../public/privacy/index.html'), 'utf8');
  assert.doesNotMatch(raw, /@gmail\.com|\b\d{10}\b/, 'the page itself holds no personal details');
});

test('place search is spaced out, cached, and fails politely, so the free OpenStreetMap service is not abused', async () => {
  const cfg = require('../src/config');
  const geo = require('../src/services/geo');
  const { translate } = require('../src/errors-ta');
  const realFetch = global.fetch;
  const saved = { key: cfg.googleMapsKey, gap: cfg.osmMinIntervalMs, max: cfg.osmQueueMax };
  const calls = [];
  let failNext = false;
  global.fetch = (url, opts) => {
    if (!String(url).includes('nominatim.openstreetmap.org')) return realFetch(url, opts);
    calls.push({ at: Date.now(), q: new URL(url).searchParams.get('q') });
    if (failNext) return Promise.resolve({ ok: false, status: 429, json: async () => ({}) });
    return Promise.resolve({ ok: true, status: 200, json: async () => [{ name: 'Place', display_name: 'Place, Tamil Nadu', lat: '12.1', lon: '78.1' }] });
  };
  try {
    cfg.googleMapsKey = ''; // the free service answers, not Google
    cfg.osmMinIntervalMs = 80;
    cfg.osmQueueMax = 4;
    geo.clearCache();

    // Four different searches at the same instant start one gap apart, not all at once.
    await Promise.all(['aa town', 'bb town', 'cc town', 'dd town'].map((q) => geo.searchPlaces(q)));
    assert.equal(calls.length, 4);
    for (let i = 1; i < calls.length; i++) assert.ok(calls[i].at - calls[i - 1].at >= 70, `calls ${i - 1} and ${i} were only ${calls[i].at - calls[i - 1].at} ms apart`);

    // The same question typed differently is answered from the cache, with no new call.
    const before = calls.length;
    await geo.searchPlaces('AA   Town');
    await geo.searchPlaces(' aa town ');
    assert.equal(calls.length, before, 'repeats are served from the cache');

    // Too many waiting at once: the extra ones are told it is busy, politely, and the others still work.
    geo.clearCache();
    calls.length = 0;
    const burst = await Promise.allSettled(['q1 xx', 'q2 xx', 'q3 xx', 'q4 xx', 'q5 xx', 'q6 xx'].map((q) => geo.searchPlaces(q)));
    const refused = burst.filter((r) => r.status === 'rejected');
    assert.ok(refused.length >= 2, 'the overflow is refused');
    assert.ok(refused.every((r) => r.reason.status === 503 && /busy/.test(r.reason.message)));
    assert.ok(burst.filter((r) => r.status === 'fulfilled').length >= 4, 'the ones inside the limit still get answers');
    assert.match(translate(refused[0].reason.message, 'ta'), /[஀-௿]/, 'and the message exists in Tamil');

    // The provider failing gives a friendly message, and the failure is not remembered.
    geo.clearCache();
    failNext = true;
    await assert.rejects(geo.searchPlaces('zz failing'), (e) => e.status === 503 && /temporarily unavailable/.test(e.message));
    failNext = false;
    assert.equal((await geo.searchPlaces('zz failing')).length, 1, 'the next try goes to the service again and works');
  } finally {
    global.fetch = realFetch;
    cfg.googleMapsKey = saved.key;
    cfg.osmMinIntervalMs = saved.gap;
    cfg.osmQueueMax = saved.max;
    geo.clearCache();
  }
  // Over HTTP: a search needs at least three letters (the apps send nothing shorter).
  const cust = await loginWithOtp('9000000891', 'Searcher');
  assert.equal((await api('GET', '/api/places/search?q=ab', null, cust.token)).status, 400);
});

test('sign-in codes are limited per phone number, not per internet address', async () => {
  const phone = '9000000901';
  const other = '9000000902';
  const ask = (p) => api('POST', '/api/auth/send-otp', { phone: p });
  const skipWait = (p) => db.query(`UPDATE otps SET sent_at = now() - interval '1 minute' WHERE phone = $1`, [p]); // the 30 s resend wait

  // The first few codes for a number go out, one resend wait apart.
  for (let i = 1; i <= cfgFor().otpMaxSendsPerHour; i++) {
    assert.equal((await ask(phone)).status, 200, `code ${i}`);
    await skipWait(phone);
  }
  // The next is refused, with a message that says why, and the apps' Tamil text exists for it.
  const refused = await ask(phone);
  assert.equal(refused.status, 429);
  assert.match(refused.body.error, /Too many codes/);
  const ta = await fetch(`${base}/api/auth/send-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept-Language': 'ta' }, body: JSON.stringify({ phone }) });
  assert.match((await ta.json()).error, /[஀-௿]/);

  // Someone else on the same internet address is not affected at all.
  assert.equal((await ask(other)).status, 200);
  assert.equal((await ask('9000000903')).status, 200);

  // After an hour the allowance is back.
  await db.query(`UPDATE otps SET window_start = now() - interval '61 minutes', sent_at = now() - interval '1 minute' WHERE phone = $1`, [phone]);
  assert.equal((await ask(phone)).status, 200);

  // Signing in successfully starts the count again.
  const { devOtp } = (await ask(other).then((r) => (r.status === 200 ? r : (skipWait(other), ask(other))))).body;
  assert.ok(devOtp);
  assert.equal((await api('POST', '/api/auth/verify-otp', { phone: other, otp: devOtp, name: 'Counter' })).status, 200);
  assert.equal((await db.query('SELECT 1 FROM otps WHERE phone = $1', [other])).rowCount, 0, 'the record, and so the count, is cleared');
});
function cfgFor() {
  return require('../src/config');
}

test('fake and prank bookings are stopped, the office can still book, and it can switch a customer off', async () => {
  const cfg = require('../src/config');
  const admin = await ok('POST', '/api/auth/admin-login', { phone: '9000000001', password: 'admin-pass-1' });
  const disp = await dispatcherFor(admin);
  const book = (c) => api('POST', '/api/rides', { pickup: PICKUP, drop: DROP }, c.token);
  const bookAndCancel = async (c, canceller = c) => {
    const r = await book(c);
    assert.ok(r.status < 300, `booking should work: ${r.status} ${JSON.stringify(r.body)}`);
    const path = canceller === c ? `/api/rides/${r.body.id}/cancel` : `/api/admin/rides/${r.body.id}/cancel`;
    await ok('POST', path, {}, canceller.token);
    return r.body;
  };

  // 1. Too many cancellations in a day: the next booking is refused, in Tamil too, and the office can still book for them.
  const prank = await loginWithOtp('9000000911', 'Prank Caller');
  for (let i = 0; i < cfg.customerCancelLimitPerDay; i++) await bookAndCancel(prank);
  const refused = await book(prank);
  assert.equal(refused.status, 429);
  assert.match(refused.body.error, /cancelled several rides/);
  const ta = await fetch(`${base}/api/rides`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept-Language': 'ta', Authorization: `Bearer ${prank.token}` }, body: JSON.stringify({ pickup: PICKUP, drop: DROP }) });
  assert.match((await ta.json()).error, /[஀-௿]/);
  const byOffice = await ok('POST', '/api/admin/rides', { customerPhone: '9000000911', customerName: 'Prank Caller', pickup: PICKUP, drop: DROP, autoDispatch: false }, disp.token);
  assert.equal(byOffice.source, 'phone', 'phone bookings are never limited');
  const other = await loginWithOtp('9000000912', 'Honest Customer');
  assert.ok((await book(other)).status < 300, 'someone else is not affected');
  await ok('POST', `/api/rides/${(await ok('GET', '/api/rides/active', null, other.token)).id}/cancel`, {}, other.token);

  // 2. Cancelling after a driver was already sent counts double.
  const drv = await addApprovedDriver(admin, { phone: '9000000921', name: 'Wasted Driver', vehicleType: 'sedan', vehicleNumber: 'TN29WT0001', vehicleModel: 'Dzire' });
  const dLogin = await loginWithOtp('9000000921');
  await ok('POST', '/api/driver/status', { online: true, lat: PICKUP.lat, lng: PICKUP.lng }, dLogin.token);
  const waster = await loginWithOtp('9000000913', 'Late Canceller');
  for (let i = 0; i < 2; i++) {
    const r = await book(waster);
    assert.ok(r.status < 300);
    await ok('POST', `/api/admin/rides/${r.body.id}/assign`, { driverId: drv.id }, disp.token);
    await ok('POST', `/api/rides/${r.body.id}/cancel`, {}, waster.token); // after the driver was sent
  }
  assert.equal((await book(waster)).status, 429, 'two late cancellations are as many as four early ones');

  // 3. Too many bookings in an hour.
  const saved = { c: cfg.customerCancelLimitPerDay, b: cfg.customerMaxBookingsPerHour };
  try {
    cfg.customerCancelLimitPerDay = 100;
    cfg.customerMaxBookingsPerHour = 2;
    const eager = await loginWithOtp('9000000914', 'Eager Booker');
    await bookAndCancel(eager);
    await bookAndCancel(eager);
    const third = await book(eager);
    assert.equal(third.status, 429);
    assert.match(third.body.error, /booked several rides/);
  } finally {
    cfg.customerCancelLimitPerDay = saved.c;
    cfg.customerMaxBookingsPerHour = saved.b;
  }

  // 4. Rides the dispatcher cancels do not count against the customer.
  const patient = await loginWithOtp('9000000915', 'Patient Customer');
  for (let i = 0; i < cfg.customerCancelLimitPerDay + 1; i++) await bookAndCancel(patient, disp);
  assert.ok((await book(patient)).status < 300);
  await ok('POST', `/api/rides/${(await ok('GET', '/api/rides/active', null, patient.token)).id}/cancel`, {}, patient.token);

  // 5. The office sees the count and can switch the customer off and on again.
  const seen = (await ok('GET', '/api/admin/customers?q=9000000911', null, disp.token)).find((c) => c.phone === '9000000911');
  assert.equal(seen.cancelsToday, cfg.customerCancelLimitPerDay);
  assert.equal(seen.isActive, true);
  assert.equal((await api('PATCH', `/api/admin/customers/${prank.user.id}`, { isActive: false }, prank.token)).status, 403, 'a customer cannot do this');
  assert.equal((await api('PATCH', `/api/admin/customers/${prank.user.id}`, { isActive: false }, dLogin.token)).status, 403, 'a driver cannot either');
  await ok('PATCH', `/api/admin/customers/${prank.user.id}`, { isActive: false }, disp.token);
  assert.equal((await api('GET', '/api/me', null, prank.token)).status, 401, 'signed out at once');
  await db.query(`DELETE FROM otps WHERE phone = '9000000911'`);
  const { devOtp } = await ok('POST', '/api/auth/send-otp', { phone: '9000000911' });
  const blockedLogin = await api('POST', '/api/auth/verify-otp', { phone: '9000000911', otp: devOtp });
  assert.equal(blockedLogin.status, 403);
  assert.match(blockedLogin.body.error, /blocked/);
  await ok('PATCH', `/api/admin/customers/${prank.user.id}`, { isActive: true }, admin.token); // the manager can too
  assert.equal((await loginWithOtp('9000000911')).user.id, prank.user.id);
  assert.equal((await api('PATCH', '/api/admin/customers/999999', { isActive: false }, disp.token)).status, 404);
  const gone = (await db.query(`SELECT id FROM users WHERE phone LIKE 'deleted-%' AND role = 'customer' LIMIT 1`)).rows[0];
  if (gone) {
    assert.equal((await api('PATCH', `/api/admin/customers/${gone.id}`, { isActive: true }, disp.token)).status, 404, 'a deleted account cannot be switched back on');
    assert.ok(!(await ok('GET', '/api/admin/customers', null, disp.token)).some((c) => c.phone.startsWith('deleted-')), 'deleted accounts are not listed');
  }
  assert.equal((await api('PATCH', `/api/admin/customers/${dLogin.user.id}`, { isActive: false }, disp.token)).status, 404, 'only customers, never a driver or office account');
});

test('every request is rate limited per person, never per shared internet address', async () => {
  const cfg = require('../src/config');
  const saved = { user: cfg.apiLimitPerMinute, anon: cfg.apiLimitAnonPerMinute };
  const get = (url, token, ip) =>
    fetch(`${base}${url}`, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(ip ? { 'X-Forwarded-For': ip } : {}) } });
  const a = await loginWithOtp('9000000931', 'Fast Clicker');
  const b = await loginWithOtp('9000000932', 'Calm Person');
  try {
    cfg.apiLimitPerMinute = 5;
    cfg.apiLimitAnonPerMinute = 3;

    // A signed-in person gets their allowance, then a clear message (in Tamil when asked for Tamil).
    for (let i = 1; i <= 5; i++) assert.equal((await get('/api/me', a.token)).status, 200, `request ${i}`);
    const over = await get('/api/me', a.token);
    assert.equal(over.status, 429);
    assert.match((await over.json()).error, /too fast/);
    const ta = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${a.token}`, 'Accept-Language': 'ta' } });
    assert.equal(ta.status, 429);
    assert.match((await ta.json()).error, /[\u0B80-\u0BFF]/);

    // Another person, even from the very same internet address, is not affected.
    assert.equal((await get('/api/me', b.token)).status, 200);

    // Without a valid sign-in the count is per address, and a different address has its own count.
    for (let i = 1; i <= 3; i++) assert.notEqual((await get('/api/me', null, '203.0.113.50')).status, 429, `anon request ${i}`);
    assert.equal((await get('/api/me', null, '203.0.113.50')).status, 429);
    assert.equal((await get('/api/me', 'not-a-token', '203.0.113.50')).status, 429, 'a garbage token does not escape the address count');
    assert.notEqual((await get('/api/me', null, '203.0.113.51')).status, 429);

    // A valid sign-in is never counted against the address it comes from.
    assert.equal((await get('/api/me', b.token, '203.0.113.50')).status, 200, 'a signed-in person on a busy address still gets in');

    // The health check and the public pages are outside /api and never limited.
    for (let i = 0; i < 10; i++) assert.equal((await fetch(`${base}/health`)).status, 200);
  } finally {
    cfg.apiLimitPerMinute = saved.user;
    cfg.apiLimitAnonPerMinute = saved.anon;
  }
});
