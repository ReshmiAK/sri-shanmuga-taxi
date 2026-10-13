const cfg = require('../config');

// Tiny TTL cache so repeated searches do not burn API quota.
const cache = new Map();
const TTL = 10 * 60 * 1000;
function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  const value = fn();
  cache.set(key, { exp: Date.now() + TTL, value });
  value.catch(() => cache.delete(key));
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return value;
}

const get = async (url, headers) => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error(`Geo API ${res.status}`);
  return res.json();
};

// Places API (New) — the legacy Places Text Search is disabled on new projects / demo keys.
async function searchGoogle(q, near) {
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    signal: AbortSignal.timeout(6000),
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': cfg.googleMapsKey,
      'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.location',
    },
    body: JSON.stringify({
      textQuery: q,
      regionCode: 'IN',
      locationBias: { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 50000 } },
    }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`Places API: ${j.error?.message || res.status}`);
  return (j.places || []).slice(0, 6).map((p) => ({
    name: p.displayName?.text || p.formattedAddress,
    address: p.formattedAddress,
    lat: p.location?.latitude,
    lng: p.location?.longitude,
  }));
}

async function searchOsm(q, near) {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', q);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('countrycodes', 'in');
  url.searchParams.set('limit', '6');
  // Prefer results within ~1 degree of the service area, but do not exclude others (outstation).
  url.searchParams.set('viewbox', `${near.lng - 1},${near.lat + 1},${near.lng + 1},${near.lat - 1}`);
  const j = await get(url, { 'User-Agent': cfg.nominatimUserAgent });
  return j.map((r) => ({
    name: r.name || r.display_name.split(',')[0],
    address: r.display_name,
    lat: parseFloat(r.lat),
    lng: parseFloat(r.lon),
  }));
}

function searchPlaces(q, near = cfg.searchBias) {
  const key = `s:${q.toLowerCase()}`;
  return cached(key, async () => {
    if (cfg.googleMapsKey) {
      try {
        return await searchGoogle(q, near);
      } catch (e) {
        console.warn('Google place search failed, using OpenStreetMap:', e.message);
      }
    }
    return searchOsm(q, near);
  });
}

// The Geocoding API (reverse lookup) needs billing enabled, unlike Routes/Places (New), so a demo
// key without billing fails here even though the rest of Google Maps works. Try it, but fall back
// to OpenStreetMap on any failure rather than surface an error for just this one lookup.
async function reverseGoogle(lat, lng) {
  const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  url.searchParams.set('latlng', `${lat},${lng}`);
  url.searchParams.set('key', cfg.googleMapsKey);
  const j = await get(url);
  const r = j.results?.[0];
  if (j.status !== 'OK' || !r) throw new Error(`Geocoding API: ${j.status}`);
  return { address: r.formatted_address };
}

async function reverseOsm(lat, lng) {
  const url = new URL('https://nominatim.openstreetmap.org/reverse');
  url.searchParams.set('lat', lat);
  url.searchParams.set('lon', lng);
  url.searchParams.set('format', 'jsonv2');
  const j = await get(url, { 'User-Agent': cfg.nominatimUserAgent });
  return { address: j.display_name || `${lat.toFixed(5)}, ${lng.toFixed(5)}` };
}

async function reverse(lat, lng) {
  const key = `r:${lat.toFixed(4)},${lng.toFixed(4)}`;
  return cached(key, async () => {
    if (cfg.googleMapsKey) {
      try {
        return await reverseGoogle(lat, lng);
      } catch (e) {
        console.warn('Google reverse geocode failed, using OpenStreetMap:', e.message);
      }
    }
    return reverseOsm(lat, lng);
  });
}

module.exports = { searchPlaces, reverse };
