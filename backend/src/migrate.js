// Creates tables, default fare rules and the first admin. Safe to run repeatedly.
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const db = require('./db');
const cfg = require('./config');
const { normalizePhone } = require('./utils');

// Starter rates based on published Dharmapuri/Tamil Nadu call-taxi tariffs (Sep 2026: Balaji City Taxi,
// SS Drop Taxi Dharmapuri, HurryUp Cabs) — check current local operator rates before relying on these.
// Every field here is live: see backend/src/services/fare.js for exactly how local (base + per km,
// floored at min fare, with a night surcharge) and outstation (per km, floored at a daily minimum,
// plus a flat daily driver allowance) fares are worked out.
const DEFAULT_FARES = [
  // type, label, seats, base, baseKm, perKm, perMin, minFare, night%, wait/min, outKm, outMinKmDay, allowanceDay, order
  ['hatchback', 'Hatchback', 4, 60, 2, 13, 0.5, 100, 25, 1, 12, 250, 400, 1],
  ['sedan', 'Sedan', 4, 70, 2, 15, 0.5, 120, 25, 1.5, 14, 250, 400, 2],
  ['suv', 'SUV / Innova', 7, 100, 2, 19, 0.75, 180, 25, 2, 18, 300, 500, 3],
  ['traveller', 'Tempo Traveller', 12, 150, 2, 22, 1, 250, 25, 3, 20, 300, 600, 4],
];

async function main() {
  await db.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

  const { rows } = await db.query('SELECT COUNT(*) AS n FROM fare_rules');
  if (rows[0].n === 0) {
    for (const f of DEFAULT_FARES) {
      await db.query(
        `INSERT INTO fare_rules (vehicle_type,label,seats,base_fare,base_km,per_km,per_min,min_fare,
           night_percent,waiting_per_min,outstation_per_km,outstation_min_km_day,driver_allowance_day,sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        f
      );
    }
    console.log('Added default fare rules');
  }

  if (cfg.adminPhone && cfg.adminPassword) {
    const phone = normalizePhone(cfg.adminPhone);
    if (!phone) throw new Error('ADMIN_PHONE is not a valid 10-digit mobile number');
    const hash = await bcrypt.hash(cfg.adminPassword, 10);
    await db.query(
      `INSERT INTO users (phone, name, role, password_hash) VALUES ($1, 'Dispatcher', 'admin', $2)
       ON CONFLICT (phone) DO UPDATE SET role='admin', password_hash=$2`,
      [phone, hash]
    );
    console.log(`Admin ready: ${phone}`);
  } else {
    console.log('Skipped admin creation (set ADMIN_PHONE and ADMIN_PASSWORD)');
  }
  await db.pool.end();
  console.log('Database ready');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
