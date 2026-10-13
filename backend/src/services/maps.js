const cfg = require('../config');
const { haversineKm, round1 } = require('../utils');

const TIMEOUT = () => AbortSignal.timeout(6000);

// Routes API (the current, billing-free-tier-friendly replacement for the legacy Distance Matrix API,
// which Google has been disabling on new projects / demo keys).
async function google(from, to) {
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    signal: TIMEOUT(),
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': cfg.googleMapsKey,
      'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters',
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
      destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
      travelMode: 'DRIVE',
    }),
  });
  const data = await res.json();
  const route = data.routes?.[0];
  if (!res.ok || !route) throw new Error(`Routes API: ${data.error?.message || res.status}`);
  const seconds = parseInt(route.duration, 10) || 0; // duration comes back as a string like "930s"
  return { distanceKm: round1(route.distanceMeters / 1000), durationMin: Math.round(seconds / 60), source: 'google' };
}

async function osrm(from, to) {
  const url = `${cfg.osrmUrl}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false`;
  const data = await (await fetch(url, { signal: TIMEOUT() })).json();
  const r = data.routes?.[0];
  if (!r) throw new Error('OSRM: no route');
  return { distanceKm: round1(r.distance / 1000), durationMin: Math.round(r.duration / 60), source: 'osrm' };
}

// Straight line x 1.35 approximates road distance. Good enough for a first version, not for billing.
function estimate(from, to, outstation) {
  const km = haversineKm(from, to) * 1.35;
  const speed = outstation ? 45 : 28;
  return { distanceKm: round1(km), durationMin: Math.max(1, Math.round((km / speed) * 60)), source: 'estimate' };
}

async function getRoute(from, to, { outstation = false } = {}) {
  try {
    if (cfg.routingProvider === 'google') return await google(from, to);
    if (cfg.routingProvider === 'osrm') return await osrm(from, to);
  } catch (e) {
    console.warn('Routing failed, using straight-line estimate:', e.message);
  }
  return estimate(from, to, outstation);
}

// Road geometry for drawing the route on a map. Always asks OSRM (it is free and returns the line), whatever
// provider prices the fare; if it fails the caller gets a straight line so the map still shows something.
async function getPath(from, to) {
  try {
    const url = `${cfg.osrmUrl}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
    const data = await (await fetch(url, { signal: TIMEOUT() })).json();
    const r = data.routes?.[0];
    if (!r) throw new Error('no route');
    return {
      points: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
      distanceKm: round1(r.distance / 1000),
      durationMin: Math.max(1, Math.round(r.duration / 60)),
      straight: false,
    };
  } catch (e) {
    console.warn('Route path failed, drawing a straight line:', e.message);
    const est = estimate(from, to);
    return { points: [[from.lat, from.lng], [to.lat, to.lng]], distanceKm: est.distanceKm, durationMin: est.durationMin, straight: true };
  }
}

module.exports = { getRoute, getPath };
