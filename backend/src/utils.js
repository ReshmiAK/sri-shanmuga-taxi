class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function haversineKm(a, b) {
  const R = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const round1 = (n) => Math.round(n * 10) / 10;

// True from 10 pm to 5 am, India time, regardless of the server's own timezone. Used for the
// local-trip night fare surcharge.
function isNightIST(date) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' }).format(date));
  return hour >= 22 || hour < 5;
}

// Indian mobile numbers: accept 10 digits, optionally prefixed by +91 / 91 / 0.
function normalizePhone(input) {
  const digits = String(input || '').replace(/\D/g, '');
  const ten = digits.length > 10 ? digits.slice(-10) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
function camelize(obj) {
  if (Array.isArray(obj)) return obj.map(camelize);
  if (obj && typeof obj === 'object' && !(obj instanceof Date)) {
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [camel(k), camelize(v)]));
  }
  return obj;
}

module.exports = { HttpError, haversineKm, round1, isNightIST, normalizePhone, camelize };
