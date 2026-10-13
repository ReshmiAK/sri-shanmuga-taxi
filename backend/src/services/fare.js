const db = require('../db');
const cfg = require('../config');
const { HttpError, round1, isNightIST } = require('../utils');
const { getRoute } = require('./maps');

async function getRules({ includeInactive = false } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM fare_rules ${includeInactive ? '' : 'WHERE active'} ORDER BY sort_order, vehicle_type`
  );
  return rows;
}

// Local trips: a base fare covers the first base_km, extra distance is billed at per_km, the total
// floors at min_fare, and a trip between 10 pm and 5 am (India time) costs night_percent more.
//
// Outstation trips: billed per km at outstation_per_km, with a minimum of outstation_min_km_day km
// billed per day — the driver still has to make the return trip, or be there and back for a round
// trip — plus a flat driver_allowance_day per day for the driver's food and stay. No night surcharge.
function computeFare(rule, { distanceKm, tripType, roundTrip, days = 1, when }) {
  const billedKm = round1(distanceKm * (roundTrip ? 2 : 1));
  if (tripType === 'outstation') {
    const effectiveKm = Math.max(billedKm, round1(Number(rule.outstation_min_km_day) * days));
    const fare = effectiveKm * Number(rule.outstation_per_km) + Number(rule.driver_allowance_day) * days;
    return { fare: Math.round(fare), billedKm: effectiveKm };
  }
  const extraKm = Math.max(0, billedKm - Number(rule.base_km));
  let fare = Number(rule.base_fare) + extraKm * Number(rule.per_km);
  if (when && isNightIST(when)) fare *= 1 + Number(rule.night_percent) / 100;
  fare = Math.max(fare, Number(rule.min_fare));
  return { fare: Math.round(fare), billedKm };
}

// One route lookup, priced for every active vehicle type.
async function quote({ pickup, drop, tripType = 'local', roundTrip = false, days = 1, when }) {
  const route = await getRoute(pickup, drop, { outstation: tripType === 'outstation' });
  if (tripType === 'local' && route.distanceKm > cfg.localMaxKm) {
    throw new HttpError(400, `This trip is over ${cfg.localMaxKm} km. Please choose Outstation.`);
  }
  if (route.distanceKm < 0.1) throw new HttpError(400, 'Pickup and drop are the same place');
  const rules = await getRules();
  const options = rules.map((rule) => ({
    vehicleType: rule.vehicle_type,
    label: rule.label,
    seats: rule.seats,
    ...computeFare(rule, { distanceKm: route.distanceKm, tripType, roundTrip, days, when }),
  }));
  return { route, options, rules };
}

async function quoteFor(vehicleType, input) {
  const q = await quote(input);
  const option = q.options.find((o) => o.vehicleType === vehicleType);
  if (!option) throw new HttpError(400, 'That vehicle type is not available');
  return { route: q.route, fare: option.fare };
}

module.exports = { getRules, computeFare, quote, quoteFor };
