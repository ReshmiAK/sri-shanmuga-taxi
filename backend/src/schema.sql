CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  phone         TEXT UNIQUE NOT NULL,
  name          TEXT,
  role          TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','driver','admin')),
  password_hash TEXT,
  language      TEXT NOT NULL DEFAULT 'ta',
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS otps (
  phone      TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts   INT NOT NULL DEFAULT 0,
  sent_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- How many codes this number asked for in the current hour, so one number cannot be flooded with SMS.
ALTER TABLE otps ADD COLUMN IF NOT EXISTS send_count INT NOT NULL DEFAULT 1;
ALTER TABLE otps ADD COLUMN IF NOT EXISTS window_start TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS drivers (
  user_id          INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  vehicle_type     TEXT NOT NULL,
  vehicle_number   TEXT NOT NULL,
  vehicle_model    TEXT,
  seats            INT NOT NULL DEFAULT 4,
  licence_no       TEXT,
  licence_expiry   DATE,
  rc_expiry        DATE,
  insurance_expiry DATE,
  approved         BOOLEAN NOT NULL DEFAULT FALSE,
  status           TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('offline','online','busy')),
  lat              DOUBLE PRECISION,
  lng              DOUBLE PRECISION,
  last_seen        TIMESTAMPTZ,
  rating_sum       INT NOT NULL DEFAULT 0,
  rating_count     INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS fare_rules (
  vehicle_type          TEXT PRIMARY KEY,
  label                 TEXT NOT NULL,
  seats                 INT NOT NULL,
  base_fare             NUMERIC NOT NULL,
  base_km               NUMERIC NOT NULL,
  per_km                NUMERIC NOT NULL,
  per_min               NUMERIC NOT NULL,
  min_fare              NUMERIC NOT NULL,
  night_percent         NUMERIC NOT NULL DEFAULT 0,
  waiting_per_min       NUMERIC NOT NULL DEFAULT 1,
  outstation_per_km     NUMERIC NOT NULL,
  outstation_min_km_day NUMERIC NOT NULL,
  driver_allowance_day  NUMERIC NOT NULL,
  sort_order            INT NOT NULL DEFAULT 0,
  active                BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS rides (
  id             SERIAL PRIMARY KEY,
  customer_id    INT REFERENCES users(id),
  customer_name  TEXT,
  customer_phone TEXT NOT NULL,
  driver_id      INT REFERENCES users(id),
  vehicle_type   TEXT NOT NULL,
  trip_type      TEXT NOT NULL DEFAULT 'local' CHECK (trip_type IN ('local','outstation')),
  round_trip     BOOLEAN NOT NULL DEFAULT FALSE,
  days           INT NOT NULL DEFAULT 1,
  status         TEXT NOT NULL DEFAULT 'requested'
                 CHECK (status IN ('scheduled','requested','assigned','arrived','started','completed','cancelled')),
  source         TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app','phone')),
  auto_dispatch  BOOLEAN NOT NULL DEFAULT TRUE,
  pickup_address TEXT NOT NULL,
  pickup_lat     DOUBLE PRECISION NOT NULL,
  pickup_lng     DOUBLE PRECISION NOT NULL,
  drop_address   TEXT NOT NULL,
  drop_lat       DOUBLE PRECISION NOT NULL,
  drop_lng       DOUBLE PRECISION NOT NULL,
  distance_km    NUMERIC,
  duration_min   NUMERIC,
  fare_estimate  NUMERIC NOT NULL,
  fare_final     NUMERIC,
  commission     NUMERIC,
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','upi')),
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid')),
  start_otp      TEXT NOT NULL,
  scheduled_at   TIMESTAMPTZ,
  notes          TEXT,
  cancel_reason  TEXT,
  cancelled_by   TEXT,
  rating         INT CHECK (rating BETWEEN 1 AND 5),
  review         TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  assigned_at    TIMESTAMPTZ,
  arrived_at     TIMESTAMPTZ,
  started_at     TIMESTAMPTZ,
  completed_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS rides_customer_idx ON rides (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS rides_driver_idx   ON rides (driver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS rides_status_idx   ON rides (status);

-- Drivers start unapproved: the admin approves them after checking their documents.
-- Existing drivers keep their current approval; only newly added drivers default to FALSE.
-- Two kinds of office login: the admin (the manager: approves drivers, fleet, fares, reports, and watches
-- the day) and the dispatcher (takes phone bookings and assigns rides). Neither can do the other's job.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer','driver','admin','dispatcher'));

ALTER TABLE drivers ALTER COLUMN approved SET DEFAULT FALSE;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS approved_by INT REFERENCES users(id);
-- A driver the admin turned down at the first review. Cleared if the admin later approves them.
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS reject_reason TEXT;
-- A driver can register in the app before the office has given them a vehicle, and says when the
-- application (details and documents) is complete and ready to review.
ALTER TABLE drivers ALTER COLUMN vehicle_type DROP NOT NULL;
ALTER TABLE drivers ALTER COLUMN vehicle_number DROP NOT NULL;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;

-- One file per document kind, kept in the database so pg_dump backs it up too.
CREATE TABLE IF NOT EXISTS driver_documents (
  driver_id   INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('photo','licence','rc','insurance')),
  mime        TEXT NOT NULL,
  data        BYTEA NOT NULL,
  uploaded_by INT REFERENCES users(id),
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (driver_id, kind)
);

-- Who added, approved or suspended a driver, and when.
CREATE TABLE IF NOT EXISTS driver_events (
  id        SERIAL PRIMARY KEY,
  driver_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  admin_id  INT REFERENCES users(id),
  action    TEXT NOT NULL,
  note      TEXT,
  at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Trip OTP attempts (locks after too many wrong codes) and what the driver added at the end of the trip.
ALTER TABLE rides ADD COLUMN IF NOT EXISTS otp_attempts  INT NOT NULL DEFAULT 0;
ALTER TABLE rides ADD COLUMN IF NOT EXISTS extra_charges NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE rides ADD COLUMN IF NOT EXISTS waiting_min   NUMERIC NOT NULL DEFAULT 0;

-- Firebase device tokens, one row per phone.
CREATE TABLE IF NOT EXISTS push_tokens (
  token      TEXT PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform   TEXT NOT NULL DEFAULT 'android',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_tokens_user_idx ON push_tokens (user_id);

-- Company vehicles. Only an admin adds them, and a driver account can only be created or approved
-- once a free vehicle is allocated to it (drivers.vehicle_id). The vehicle_* columns on drivers are
-- a copy kept in step with the vehicle so dispatch and ride queries need no join.
CREATE TABLE IF NOT EXISTS vehicles (
  id               SERIAL PRIMARY KEY,
  vehicle_type     TEXT NOT NULL,
  vehicle_number   TEXT NOT NULL UNIQUE,
  vehicle_model    TEXT,
  seats            INT NOT NULL DEFAULT 4,
  rc_expiry        DATE,
  insurance_expiry DATE,
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_by       INT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vehicle_documents (
  vehicle_id  INT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('rc','insurance')),
  mime        TEXT NOT NULL,
  data        BYTEA NOT NULL,
  uploaded_by INT REFERENCES users(id),
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (vehicle_id, kind)
);

ALTER TABLE drivers ADD COLUMN IF NOT EXISTS vehicle_id INT REFERENCES vehicles(id);
CREATE UNIQUE INDEX IF NOT EXISTS drivers_vehicle_unique ON drivers (vehicle_id) WHERE vehicle_id IS NOT NULL;

-- One-off backfill for drivers created before vehicles existed: every driver's own vehicle details
-- become a vehicle allocated to them. Safe to repeat; rows already linked are left alone. A driver who has
-- registered in the app and has no vehicle yet (no number or type) is skipped.
INSERT INTO vehicles (vehicle_type, vehicle_number, vehicle_model, seats, rc_expiry, insurance_expiry)
SELECT DISTINCT ON (vehicle_number) vehicle_type, vehicle_number, vehicle_model, seats, rc_expiry, insurance_expiry
FROM drivers WHERE vehicle_id IS NULL AND vehicle_number IS NOT NULL AND vehicle_type IS NOT NULL ORDER BY vehicle_number, user_id
ON CONFLICT (vehicle_number) DO NOTHING;

UPDATE drivers d SET vehicle_id = v.id
FROM (
  SELECT user_id, vehicle_number,
         ROW_NUMBER() OVER (PARTITION BY vehicle_number ORDER BY user_id) AS rn
  FROM drivers WHERE vehicle_id IS NULL AND vehicle_number IS NOT NULL
) f
JOIN vehicles v ON v.vehicle_number = f.vehicle_number
WHERE d.user_id = f.user_id AND f.rn = 1
  AND NOT EXISTS (SELECT 1 FROM drivers x WHERE x.vehicle_id = v.id);

-- Move each RC / insurance file from the driver to their vehicle (the driver copy is then redundant).
INSERT INTO vehicle_documents (vehicle_id, kind, mime, data, uploaded_by, uploaded_at)
SELECT d.vehicle_id, x.kind, x.mime, x.data, x.uploaded_by, x.uploaded_at
FROM driver_documents x JOIN drivers d ON d.user_id = x.driver_id
WHERE x.kind IN ('rc','insurance') AND d.vehicle_id IS NOT NULL
ON CONFLICT (vehicle_id, kind) DO NOTHING;
DELETE FROM driver_documents x USING drivers d
WHERE x.driver_id = d.user_id AND x.kind IN ('rc','insurance') AND d.vehicle_id IS NOT NULL;

-- A customer can share a live link to one trip with family. The token is long and random, only that
-- trip's status, vehicle and live position are visible through it, and the customer can switch it off.
ALTER TABLE rides ADD COLUMN IF NOT EXISTS share_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS rides_share_token_idx ON rides (share_token) WHERE share_token IS NOT NULL;

-- A customer's saved places (Home, Work, or any short label). One row per label per customer.
CREATE TABLE IF NOT EXISTS saved_places (
  id         SERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  address    TEXT NOT NULL,
  lat        DOUBLE PRECISION NOT NULL,
  lng        DOUBLE PRECISION NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, label)
);

-- Places a customer chose as a drop recently, so the search screen can offer them again.
CREATE TABLE IF NOT EXISTS recent_places (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address TEXT NOT NULL,
  lat     DOUBLE PRECISION NOT NULL,
  lng     DOUBLE PRECISION NOT NULL,
  used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, address)
);

-- When a ride was cancelled, so "cancelled several rides today" can be counted.
ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
