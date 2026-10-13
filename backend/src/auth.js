const jwt = require('jsonwebtoken');
const cfg = require('./config');
const db = require('./db');
const { HttpError } = require('./utils');

const sign = (user) => jwt.sign({ id: user.id, role: user.role }, cfg.jwtSecret, { expiresIn: '60d' });
const verify = (token) => jwt.verify(token, cfg.jwtSecret);

// requireAuth()            -> any logged-in user
// requireAuth('admin')     -> only these roles
function requireAuth(...roles) {
  return async (req, _res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new HttpError(401, 'Please log in');
    let payload;
    try {
      payload = verify(token);
    } catch {
      throw new HttpError(401, 'Session expired, please log in again');
    }
    const { rows } = await db.query(
      'SELECT id, phone, name, role, language, is_active FROM users WHERE id = $1',
      [payload.id]
    );
    const user = rows[0];
    if (!user || !user.is_active) throw new HttpError(401, 'Account not available');
    if (roles.length && !roles.includes(user.role)) throw new HttpError(403, 'Not allowed');
    req.user = user;
    next();
  };
}

module.exports = { sign, verify, requireAuth };
