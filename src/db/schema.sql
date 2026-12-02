-- Saathi Care database schema (PostgreSQL)

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone         VARCHAR(16) UNIQUE NOT NULL,
  name          VARCHAR(100) NOT NULL DEFAULT 'User',
  role          VARCHAR(16) NOT NULL DEFAULT 'family' CHECK (role IN ('family','attendant','admin')),
  aadhaar_verified BOOLEAN NOT NULL DEFAULT FALSE,
  kyc_reference VARCHAR(64),
  trust_score   INT NOT NULL DEFAULT 0,
  fcm_token     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(120);
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_type VARCHAR(16) NOT NULL DEFAULT 'family_member';
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS otp_codes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone      VARCHAR(16) NOT NULL,
  code       VARCHAR(6) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_otp_phone ON otp_codes(phone, created_at DESC);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked    BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS attendants (
  user_id          UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  photo_url        TEXT,
  id_verified      BOOLEAN NOT NULL DEFAULT FALSE,
  police_verified  BOOLEAN NOT NULL DEFAULT FALSE,
  training_cert    TEXT,
  rating           NUMERIC(3,2) NOT NULL DEFAULT 5.0,
  jobs_done        INT NOT NULL DEFAULT 0,
  status           VARCHAR(16) NOT NULL DEFAULT 'offline' CHECK (status IN ('available','on_trip','offline')),
  vehicle          VARCHAR(32),
  current_lat      DOUBLE PRECISION,
  current_lng      DOUBLE PRECISION,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS patients (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name              VARCHAR(100) NOT NULL,
  age               INT NOT NULL,
  gender            VARCHAR(10) NOT NULL,
  condition         TEXT NOT NULL DEFAULT '',
  mobility          VARCHAR(20) NOT NULL DEFAULT 'walk',
  allergies         TEXT NOT NULL DEFAULT '',
  emergency_contact VARCHAR(16) NOT NULL,
  photo_url         TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_patients_family ON patients(family_id);

CREATE TABLE IF NOT EXISTS hospitals (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       VARCHAR(120) NOT NULL,
  address    TEXT NOT NULL,
  city       VARCHAR(60) NOT NULL,
  lat        DOUBLE PRECISION NOT NULL,
  lng        DOUBLE PRECISION NOT NULL,
  partnered  BOOLEAN NOT NULL DEFAULT FALSE,
  contact    VARCHAR(16),
  active     BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS bookings (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code               VARCHAR(12) UNIQUE NOT NULL,
  family_id          UUID NOT NULL REFERENCES users(id),
  patient_id         UUID NOT NULL REFERENCES patients(id),
  hospital_id        UUID NOT NULL REFERENCES hospitals(id),
  attendant_id       UUID REFERENCES users(id),
  service_type       VARCHAR(24) NOT NULL CHECK (service_type IN ('hospitalCompanion','pickupDrop','hospitalWait')),
  department         VARCHAR(60) NOT NULL DEFAULT '',
  appointment_time   TIMESTAMPTZ NOT NULL,
  pickup_time        TIMESTAMPTZ NOT NULL,
  pickup_address     TEXT NOT NULL,
  return_address     TEXT NOT NULL DEFAULT '',
  pickup_lat         DOUBLE PRECISION NOT NULL DEFAULT 0,
  pickup_lng         DOUBLE PRECISION NOT NULL DEFAULT 0,
  proof_url          TEXT,
  identity_type      VARCHAR(16),
  identity_url       TEXT,
  status             VARCHAR(24) NOT NULL DEFAULT 'pendingVerification'
                     CHECK (status IN ('pendingVerification','confirmed','attendantAssigned','enRoute',
                                       'pickedUp','atHospital','completed','rated','cancelled','noShow')),
  amount             INT NOT NULL,
  advance_amount     INT NOT NULL,
  payment_status     VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','advance_paid','paid','refunded')),
  razorpay_order_id  VARCHAR(64),
  razorpay_payment_id VARCHAR(64),
  callback_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  pickup_photo_url   TEXT,
  handover_otp       VARCHAR(6),
  attendant_lat      DOUBLE PRECISION,
  attendant_lng      DOUBLE PRECISION,
  rating             INT,
  rating_note        TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bookings_family ON bookings(family_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_attendant ON bookings(attendant_id);
CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);

CREATE TABLE IF NOT EXISTS booking_steps (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id  UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  step_key    VARCHAR(24) NOT NULL,
  label       VARCHAR(60) NOT NULL,
  position    INT NOT NULL,
  done        BOOLEAN NOT NULL DEFAULT FALSE,
  done_at     TIMESTAMPTZ,
  photo_url   TEXT,
  note        TEXT,
  UNIQUE (booking_id, step_key)
);

CREATE TABLE IF NOT EXISTS trip_locations (
  id          BIGSERIAL PRIMARY KEY,
  booking_id  UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  lat         DOUBLE PRECISION NOT NULL,
  lng         DOUBLE PRECISION NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_trip_booking ON trip_locations(booking_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS incidents (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id    UUID REFERENCES bookings(id),
  family_id     UUID NOT NULL REFERENCES users(id),
  type          VARCHAR(16) NOT NULL CHECK (type IN ('support','companion','family','ambulance','sos')),
  status        VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  note          TEXT NOT NULL DEFAULT '',
  lat           DOUBLE PRECISION,
  lng           DOUBLE PRECISION,
  handled_by    UUID REFERENCES users(id),
  resolved_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status, created_at DESC);

CREATE TABLE IF NOT EXISTS payments (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id          UUID NOT NULL REFERENCES bookings(id),
  amount              INT NOT NULL,
  kind                VARCHAR(12) NOT NULL CHECK (kind IN ('advance','balance','refund')),
  method              VARCHAR(16),
  razorpay_order_id   VARCHAR(64),
  razorpay_payment_id VARCHAR(64),
  status              VARCHAR(12) NOT NULL DEFAULT 'created' CHECK (status IN ('created','success','failed')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS documents (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id  UUID REFERENCES patients(id) ON DELETE SET NULL,
  booking_id  UUID REFERENCES bookings(id) ON DELETE SET NULL,
  category    VARCHAR(20) NOT NULL,
  subtype     VARCHAR(80) NOT NULL DEFAULT '',
  title       VARCHAR(120) NOT NULL,
  url         TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_documents_family ON documents(family_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_data (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key        VARCHAR(40) NOT NULL,
  value      JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, key)
);

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS service_otp VARCHAR(6);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS service_otp_expires TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS service_started_at TIMESTAMPTZ;

-- ===== Partner app: rejections + extra booking fields =====
CREATE TABLE IF NOT EXISTS booking_rejections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  attendant_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (booking_id, attendant_id)
);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS services JSONB NOT NULL DEFAULT '[]';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS instructions TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS landmark TEXT;

-- ===== Partner earnings adjustments (bonus / penalty / compensation / tds) =====
CREATE TABLE IF NOT EXISTS partner_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attendant_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  booking_id UUID REFERENCES bookings(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bonus','incentive','compensation','penalty','tds','adjustment')),
  amount INTEGER NOT NULL,            -- positive = credit, negative = deduction
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','paid','failed')),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS partner_withdrawals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attendant_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  method TEXT NOT NULL DEFAULT 'bank',
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','paid','failed')),
  reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ
);

-- ===== Admin panel: block accounts + audit trail of admin actions =====
ALTER TABLE users ADD COLUMN IF NOT EXISTS blocked BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS admin_audit (
  id         BIGSERIAL PRIMARY KEY,
  admin_id   UUID REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  target_id  TEXT,
  details    JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit(created_at DESC);

-- ===== Admin panel part 3: settings (service on/off) + service areas =====
CREATE TABLE IF NOT EXISTS app_settings (
  key        VARCHAR(40) PRIMARY KEY,
  value      JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS service_areas (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city       VARCHAR(60) NOT NULL,
  area       VARCHAR(80) NOT NULL,
  pincodes   TEXT NOT NULL DEFAULT '',
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ===== Admin panel part 4: support tickets + announcements =====
CREATE SEQUENCE IF NOT EXISTS support_ticket_no START 1001;
CREATE TABLE IF NOT EXISTS support_tickets (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number     INT NOT NULL DEFAULT nextval('support_ticket_no'),
  user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  name       VARCHAR(100) NOT NULL,
  phone      VARCHAR(16) NOT NULL,
  category   VARCHAR(20) NOT NULL DEFAULT 'other',
  subject    VARCHAR(200) NOT NULL,
  status     VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','closed')),
  priority   VARCHAR(10) NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','urgent')),
  notes      JSONB NOT NULL DEFAULT '[]',
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_support_status ON support_tickets(status, updated_at DESC);
CREATE TABLE IF NOT EXISTS announcements (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title      VARCHAR(80) NOT NULL,
  body       TEXT NOT NULL,
  audience   VARCHAR(12) NOT NULL DEFAULT 'all' CHECK (audience IN ('all','customers','partners')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ===== Booking price breakdown (worked out on the server) =====
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS coupon VARCHAR(20);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS discount INT NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS charges JSONB;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS hospital_notes TEXT;
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(booking_id, razorpay_order_id);

-- ===== Patient extra details (the app already sends these) =====
ALTER TABLE patients ADD COLUMN IF NOT EXISTS phone VARCHAR(16) NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN IF NOT EXISTS language VARCHAR(30) NOT NULL DEFAULT 'Telugu';

-- ===== Online payments for wallet top-up and membership =====
CREATE TABLE IF NOT EXISTS money_orders (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose             VARCHAR(16) NOT NULL CHECK (purpose IN ('wallet_topup','membership')),
  plan                VARCHAR(12),
  amount              INT NOT NULL,
  razorpay_order_id   VARCHAR(64) NOT NULL UNIQUE,
  razorpay_payment_id VARCHAR(64),
  method              VARCHAR(16),
  status              VARCHAR(12) NOT NULL DEFAULT 'created' CHECK (status IN ('created','success')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at             TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_money_orders_user ON money_orders(user_id, created_at DESC);

-- ===== Admin roles: super | operations | finance | support. Admins that already exist stay "super". =====
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_role VARCHAR(16) NOT NULL DEFAULT 'super';

-- ===== Longer names in the per-user data store. The partner app saves each visit under "visit_<booking id>" (42 letters),
--       which did not fit in 40, so arrival time, expenses and document notes of a visit were never saved. =====
ALTER TABLE user_data ALTER COLUMN key TYPE VARCHAR(80);
