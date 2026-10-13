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
ALTER TABLE drivers ALTER COLUMN approved SET DEFAULT FALSE;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS approved_by INT REFERENCES users(id);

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
