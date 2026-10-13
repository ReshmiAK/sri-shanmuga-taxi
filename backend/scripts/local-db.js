#!/usr/bin/env node
// A local PostgreSQL that runs from inside this project, for when there is no system-wide
// Postgres installed (or you don't have the Administrator rights needed to install one as a
// Windows service). Data lives in backend/.local-pgdata, which is gitignored.
//
//   npm run db:start   — first run creates the cluster and the taxi / taxi_test databases;
//                         every run after that just starts it. Leave it running.
//   Then, in another terminal: npm run migrate, npm start, npm test — DATABASE_URL in .env.example
//   (postgres://taxi:taxi@localhost:5432/taxi) already matches what this creates.
//
// If you later install a real Postgres (as a Windows service, in Docker, wherever), just stop
// using this script — nothing else in the project depends on it.
const fs = require('fs');
const path = require('path');
// embedded-postgres ships as ESM only; requiring it from CommonJS gives back { default: ... }.
const EmbeddedPostgres = require('embedded-postgres').default;
const { Client } = require('pg');

const DATA_DIR = path.join(__dirname, '../.local-pgdata');
const PORT = 5432;
const USER = 'taxi';
const PASSWORD = 'taxi';

const pg = new EmbeddedPostgres({ databaseDir: DATA_DIR, user: USER, password: PASSWORD, port: PORT, persistent: true });

async function ensureDatabase(name) {
  const c = new Client({ host: '127.0.0.1', port: PORT, user: USER, password: PASSWORD, database: 'postgres' });
  await c.connect();
  const { rowCount } = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!rowCount) await c.query(`CREATE DATABASE ${name}`);
  await c.end();
}

async function main() {
  const firstRun = !fs.existsSync(DATA_DIR);
  if (firstRun) {
    console.log('First run: creating the local database cluster (this happens once)...');
    await pg.initialise();
  }
  await pg.start();
  await ensureDatabase('taxi');
  await ensureDatabase('taxi_test');
  console.log(`\nLocal Postgres is running on port ${PORT} (user: ${USER}, password: ${PASSWORD}).`);
  console.log('Leave this running. In another terminal: npm run migrate, then npm start (or npm test).');
  console.log('Press Ctrl+C here to stop it.\n');

  const shutdown = async () => {
    console.log('\nStopping...');
    await pg.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
