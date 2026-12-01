require('dotenv').config();

const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

const cfg = {
  port: num(env.PORT, 4000),
  isProd: env.NODE_ENV === 'production',
  databaseUrl: env.DATABASE_URL || 'postgres://taxi:taxi@localhost:5432/taxi',
  jwtSecret: env.JWT_SECRET || 'dev-only-change-me',
  // Public address of this server (https://taxi.example.com), used to build links people can open.
  // Leave empty and the app builds links from the address it already talks to.
  publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
  // How long a trip link keeps working after the trip ends.
  shareLingerHours: num(env.SHARE_LINGER_HOURS, 2),

  // OTP. In dev mode the code is printed to the console and returned by the API.
  otpDevMode: env.OTP_DEV_MODE === 'true',
  // At most this many sign-in codes to one phone number per hour (each costs an SMS). Per number, not per IP address.
  otpMaxSendsPerHour: num(env.OTP_MAX_SENDS_PER_HOUR, 5),
  msg91: { authKey: env.MSG91_AUTH_KEY, templateId: env.MSG91_TEMPLATE_ID },

  // Maps: 'google' | 'osrm' | 'haversine' (straight-line estimate, no key needed)
  googleMapsKey: env.GOOGLE_MAPS_API_KEY,
  routingProvider: env.ROUTING_PROVIDER || (env.GOOGLE_MAPS_API_KEY ? 'google' : 'haversine'),
  osrmUrl: env.OSRM_URL || 'https://router.project-osrm.org',
  nominatimUserAgent: env.NOMINATIM_USER_AGENT || 'ShanmugaTaxi/0.1 (contact: set-your-email@example.com)',
  searchBias: { lat: num(env.SEARCH_BIAS_LAT, 12.1211), lng: num(env.SEARCH_BIAS_LNG, 78.1582) }, // Dharmapuri

  // A ceiling on how many requests one person can make a minute to any part of the API, so one broken or abusive
  // client cannot swamp the server. Signed-in people are counted one by one (never by shared internet address, which a
  // whole mobile network can share). Requests with no valid sign-in are counted per address, at a lower ceiling.
  // Normal use is about 10 to 40 a minute, so these leave plenty of room.
  apiLimitPerMinute: num(env.API_RATE_LIMIT_PER_MIN, 300),
  apiLimitAnonPerMinute: num(env.API_RATE_LIMIT_ANON_PER_MIN, 120),

  // Against fake and prank bookings from the app (phone bookings taken by the office are never limited).
  // A customer may book this many rides an hour, and cancel this many a day; cancelling after a driver was
  // already sent counts as two, because it wasted that driver's trip.
  customerMaxBookingsPerHour: num(env.CUSTOMER_MAX_BOOKINGS_PER_HOUR, 6),
  customerCancelLimitPerDay: num(env.CUSTOMER_CANCEL_LIMIT_PER_DAY, 4),

  // OpenStreetMap's free search service allows about one request per second and bans abusers. Every call to it
  // (search and reverse lookup) is spaced out by this gap, and at most this many may be waiting; beyond that a
  // customer is told the search is busy. Not used when a Google key answers the request.
  osmMinIntervalMs: num(env.OSM_MIN_INTERVAL_MS, 1100),
  osmQueueMax: num(env.OSM_QUEUE_MAX, 8),

  // Push notifications (Firebase Cloud Messaging): path to the service-account JSON file, or the JSON itself.
  firebaseServiceAccount: env.FIREBASE_SERVICE_ACCOUNT,

  // Business rules
  commissionPercent: num(env.COMMISSION_PERCENT, 0),
  dispatchRadiusKm: num(env.DISPATCH_RADIUS_KM, 8),
  // The nearest driver gets this long as first refusal before the ride opens to every other free driver.
  priorityOfferTimeoutSec: num(env.PRIORITY_OFFER_TIMEOUT_SEC, 8),
  offerTimeoutSec: num(env.OFFER_TIMEOUT_SEC, 20), // then everyone else gets this long, first to accept wins
  localMaxKm: num(env.LOCAL_MAX_KM, 50),
  scheduleLeadMin: 20,
  maxOtpAttempts: num(env.MAX_OTP_ATTEMPTS, 5), // wrong trip-OTP tries before the ride is locked
  extraChargesMax: num(env.EXTRA_CHARGES_MAX, 2000), // most a driver can add (toll, parking) at the end of a trip
  waitingMaxMin: num(env.WAITING_MAX_MIN, 120),
  driverCancelLimitPerDay: num(env.DRIVER_CANCEL_LIMIT_PER_DAY, 3), // cancelling an assigned ride this many times in a day suspends the driver

  // Who people can contact about their data. Shown on the public privacy page (/privacy/), which the Play Store requires.
  contact: { email: env.CONTACT_EMAIL || '', phone: env.CONTACT_PHONE || '', address: env.CONTACT_ADDRESS || '' },

  // First admin, created by `npm run migrate`
  adminPhone: env.ADMIN_PHONE,
  adminPassword: env.ADMIN_PASSWORD,
};

if (cfg.isProd) {
  if (cfg.jwtSecret === 'dev-only-change-me') throw new Error('Set JWT_SECRET in production');
  if (cfg.otpDevMode) throw new Error('OTP_DEV_MODE must be false in production');
  if (!cfg.contact.email || !cfg.contact.phone) console.warn('CONTACT_EMAIL and CONTACT_PHONE are not set: the privacy page will ask people to contact an unnamed office.');
}

module.exports = cfg;
