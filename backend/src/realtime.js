const { Server } = require('socket.io');
const db = require('./db');
const { verify } = require('./auth');

let io = null;
const lastWrite = new Map(); // driverId -> timestamp, throttles DB writes

function init(httpServer) {
  io = new Server(httpServer, { cors: { origin: '*' } });

  io.use(async (socket, next) => {
    try {
      const payload = verify(socket.handshake.auth?.token);
      const { rows } = await db.query('SELECT id, role, is_active FROM users WHERE id = $1', [payload.id]);
      if (!rows[0] || !rows[0].is_active) return next(new Error('unauthorized'));
      socket.user = rows[0];
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const u = socket.user;
    socket.join(`user:${u.id}`);
    if (u.role === 'admin' || u.role === 'dispatcher') socket.join('admins');
    if (u.role === 'driver') {
      socket.on('driver:location', (p) => handleLocation(u.id, p).catch((e) => console.error('location', e.message)));
    }
  });
  return io;
}

const disconnectUser = (id) => io && id && io.in(`user:${id}`).disconnectSockets(true);
const toUser = (id, event, payload) => io && id && io.to(`user:${id}`).emit(event, payload);
const toAdmins = (event, payload) => io && io.to('admins').emit(event, payload);

async function handleLocation(driverId, p) {
  if (!p || typeof p.lat !== 'number' || typeof p.lng !== 'number') return;
  if (Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) return;
  const now = Date.now();
  if (now - (lastWrite.get(driverId) || 0) < 2000) return;
  lastWrite.set(driverId, now);

  const { rows } = await db.query(
    'UPDATE drivers SET lat = $2, lng = $3, last_seen = now() WHERE user_id = $1 AND approved RETURNING status',
    [driverId, p.lat, p.lng]
  );
  if (!rows[0]) return;
  const heading = typeof p.heading === 'number' ? p.heading : null;
  toAdmins('driver:location', { driverId, lat: p.lat, lng: p.lng, heading, status: rows[0].status });

  if (rows[0].status === 'busy') {
    const ride = await db.query(
      `SELECT id, customer_id FROM rides WHERE driver_id = $1 AND status IN ('assigned','arrived','started') LIMIT 1`,
      [driverId]
    );
    if (ride.rows[0]) {
      toUser(ride.rows[0].customer_id, 'ride:driver_location', {
        rideId: ride.rows[0].id,
        lat: p.lat,
        lng: p.lng,
        heading,
      });
    }
  }
}

module.exports = { init, toUser, toAdmins, disconnectUser, handleLocation };
