const { Pool, types } = require('pg');
const cfg = require('./config');

types.setTypeParser(1700, (v) => parseFloat(v)); // NUMERIC -> number
types.setTypeParser(20, (v) => parseInt(v, 10)); // BIGINT (COUNT) -> number
types.setTypeParser(1082, (v) => v); // DATE stays 'YYYY-MM-DD'

const pool = new Pool({ connectionString: cfg.databaseUrl, max: 10 });
pool.on('error', (e) => console.error('pg pool error', e.message));

async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

module.exports = { query: (t, p) => pool.query(t, p), tx, pool };
