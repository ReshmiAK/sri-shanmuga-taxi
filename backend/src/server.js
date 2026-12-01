const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');
const { verify } = require('./auth');
const cfg = require('./config');
const { translate } = require('./errors-ta');
const db = require('./db');
const realtime = require('./realtime');
const rides = require('./services/rides');
const { HttpError } = require('./utils');

const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

function createApp() {
  const app = express();
  app.set('trust proxy', 1); // running behind nginx / a load balancer
  app.use(helmet({ contentSecurityPolicy: false })); // the dispatcher panel uses inline scripts and a CDN
  app.use(cors());
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ ok: true });
  });

  // Per internet address, and deliberately high: a whole mobile network can share one address, so a tight limit here
  // would lock real customers out. The real protection is per phone number (resend wait, codes per hour, wrong guesses).
  const otpLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: cfg.isProd ? 300 : 5000,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new HttpError(429, 'Too many requests. Please wait a few minutes and try again.')),
  });
  app.use('/api/auth', otpLimiter);

  // Everything else under /api. The sign-in token tells us who is asking without a database lookup; a request with no
  // valid token is counted by its internet address instead.
  const whoIsAsking = (req) => {
    const header = req.headers.authorization || '';
    if (header.startsWith('Bearer ')) {
      try {
        return `user:${verify(header.slice(7)).id}`;
      } catch {
        // not a valid token: fall through to the address
      }
    }
    return `ip:${ipKeyGenerator(req.ip)}`;
  };
  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: (req) => (whoIsAsking(req).startsWith('user:') ? cfg.apiLimitPerMinute : cfg.apiLimitAnonPerMinute),
    keyGenerator: whoIsAsking,
    skip: (req) => req.method === 'OPTIONS',
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new HttpError(429, 'You are doing that too fast. Please wait a moment and try again.')),
  });
  app.use('/api', apiLimiter);

  app.use('/api', require('./routes/auth'));
  app.use('/api', require('./routes/rides'));
  app.use('/api', require('./routes/track'));
  app.use('/api/driver', require('./routes/driver'));
  app.use('/api/admin', require('./routes/admin'));

  app.use('/admin', express.static(path.join(__dirname, '../public/admin')));
  // The page to link from the Play Store ("delete account" URL): anyone can ask for their account to be deleted.
  // The privacy policy names who to contact; those details come from the server's settings, not from the code.
  app.get(['/privacy', '/privacy/'], (_req, res) => {
    const c = cfg.contact;
    const html = fs.readFileSync(path.join(__dirname, '../public/privacy/index.html'), 'utf8')
      .replace('{{CONTACT_EMAIL}}', () => escapeHtml(c.email || 'the office'))
      .replace('{{CONTACT_PHONE}}', () => escapeHtml(c.phone || 'by phone'))
      .replace('{{CONTACT_ADDRESS}}', () => escapeHtml(c.address || 'Dharmapuri, Tamil Nadu'));
    res.type('html').send(html);
  });
  app.use('/delete-account', express.static(path.join(__dirname, '../public/delete-account')));
  // The shared-trip page. Every /t/<token> serves the same file; it reads the token from its own address.
  app.get('/t/:token', (_req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
    res.sendFile(path.join(__dirname, '../public/track/index.html'));
  });
  app.get('/', (_req, res) => res.redirect('/admin/'));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    // Customers and drivers who chose Tamil get the message in Tamil where we have it.
    const say = (m) => translate(m, req.headers['accept-language']);
    if (err?.issues) {
      const i = err.issues[0];
      const where = i.path?.length && i.code !== 'custom' ? `${i.path.join('.')}: ` : '';
      return res.status(400).json({ error: `${where}${i.message}` });
    }
    if (err instanceof HttpError) return res.status(err.status).json({ error: say(err.message) });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: say('File is too large (3 MB maximum)') });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    console.error(err);
    res.status(500).json({ error: say('Something went wrong on our side') });
  });
  return app;
}

async function start(port = cfg.port) {
  const app = createApp();
  const server = http.createServer(app);
  realtime.init(server);
  await new Promise((resolve) => server.listen(port, resolve));
  await rides.startScheduler();
  console.log(`Shanmuga Taxi API listening on :${server.address().port}  (dispatcher panel: /admin/)`);
  return server;
}

async function stop(server) {
  rides.stopScheduler();
  await new Promise((r) => server.close(r));
}

if (require.main === module) {
  start().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { createApp, start, stop };
