-- 001_initial_schema.sql
-- MediBook single-clinic appointment system schema (UTC timestamps, PostgreSQL)

CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'PATIENT' CHECK (role IN ('PATIENT', 'DOCTOR', 'ADMIN')),
  full_name VARCHAR(150) NOT NULL,
  phone VARCHAR(30) NULL,
  is_active SMALLINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_users_email UNIQUE (email)
);

CREATE INDEX IF NOT EXISTS idx_users_role_name ON users (role, full_name);

CREATE TABLE IF NOT EXISTS refresh_sessions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  replaced_by_session_id BIGINT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_refresh_sessions_token_hash UNIQUE (token_hash)
);

CREATE INDEX IF NOT EXISTS idx_refresh_sessions_user_expires ON refresh_sessions (user_id, expires_at);

CREATE TABLE IF NOT EXISTS specialties (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_specialties_name UNIQUE (name),
  CONSTRAINT uq_specialties_slug UNIQUE (slug)
);

CREATE TABLE IF NOT EXISTS doctor_profiles (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  specialty_id BIGINT NOT NULL REFERENCES specialties (id) ON DELETE RESTRICT,
  qualification VARCHAR(200) NOT NULL DEFAULT '',
  consultation_room VARCHAR(50) NOT NULL DEFAULT '',
  bio TEXT NULL,
  is_bookable SMALLINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_doctor_profiles_user_id UNIQUE (user_id)
);

CREATE INDEX IF NOT EXISTS idx_doctor_profiles_bookable_specialty ON doctor_profiles (is_bookable, specialty_id);

CREATE TABLE IF NOT EXISTS doctor_invitations (
  id BIGSERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  full_name VARCHAR(150) NOT NULL,
  specialty_id BIGINT NOT NULL REFERENCES specialties (id) ON DELETE RESTRICT,
  qualification VARCHAR(200) NOT NULL DEFAULT '',
  consultation_room VARCHAR(50) NOT NULL DEFAULT '',
  token_hash CHAR(64) NOT NULL,
  invited_by_user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_doctor_invitations_token_hash UNIQUE (token_hash)
);

CREATE INDEX IF NOT EXISTS idx_doctor_invitations_email_status ON doctor_invitations (email, accepted_at, revoked_at, expires_at);

CREATE TABLE IF NOT EXISTS weekly_availability (
  id BIGSERIAL PRIMARY KEY,
  doctor_id BIGINT NOT NULL REFERENCES doctor_profiles (id) ON DELETE CASCADE,
  day_of_week SMALLINT NOT NULL,
  start_local_time TIME NOT NULL,
  end_local_time TIME NOT NULL,
  is_active SMALLINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_weekly_availability_doctor_day ON weekly_availability (doctor_id, day_of_week, is_active);

CREATE TABLE IF NOT EXISTS availability_exceptions (
  id BIGSERIAL PRIMARY KEY,
  doctor_id BIGINT NOT NULL REFERENCES doctor_profiles (id) ON DELETE CASCADE,
  exception_date DATE NOT NULL,
  is_available SMALLINT NOT NULL DEFAULT 0,
  start_local_time TIME NULL,
  end_local_time TIME NULL,
  reason VARCHAR(255) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_availability_exceptions_doctor_date UNIQUE (doctor_id, exception_date)
);

CREATE TABLE IF NOT EXISTS appointment_slots (
  id BIGSERIAL PRIMARY KEY,
  doctor_id BIGINT NOT NULL REFERENCES doctor_profiles (id) ON DELETE CASCADE,
  starts_at_utc TIMESTAMPTZ NOT NULL,
  ends_at_utc TIMESTAMPTZ NOT NULL,
  is_open SMALLINT NOT NULL DEFAULT 1,
  active_appointment_id BIGINT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_appointment_slots_doctor_start UNIQUE (doctor_id, starts_at_utc)
);

CREATE INDEX IF NOT EXISTS idx_appointment_slots_lookup ON appointment_slots (doctor_id, is_open, active_appointment_id, starts_at_utc);
CREATE INDEX IF NOT EXISTS idx_appointment_slots_active_appt ON appointment_slots (active_appointment_id);

CREATE TABLE IF NOT EXISTS appointments (
  id BIGSERIAL PRIMARY KEY,
  patient_id BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  doctor_id BIGINT NOT NULL REFERENCES doctor_profiles (id) ON DELETE RESTRICT,
  slot_id BIGINT NOT NULL REFERENCES appointment_slots (id) ON DELETE RESTRICT,
  starts_at_utc TIMESTAMPTZ NOT NULL,
  ends_at_utc TIMESTAMPTZ NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('CONFIRMED', 'CANCELLED', 'RESCHEDULED', 'COMPLETED', 'NO_SHOW')),
  reason VARCHAR(500) NOT NULL DEFAULT '',
  cancellation_reason VARCHAR(500) NULL,
  rescheduled_to_appointment_id BIGINT NULL,
  rescheduled_from_appointment_id BIGINT NULL,
  cancelled_by_user_id BIGINT NULL REFERENCES users (id) ON DELETE SET NULL,
  cancelled_at_utc TIMESTAMPTZ NULL,
  completed_at_utc TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_appointments_patient_time ON appointments (patient_id, starts_at_utc, status);
CREATE INDEX IF NOT EXISTS idx_appointments_doctor_time ON appointments (doctor_id, starts_at_utc, status);
CREATE INDEX IF NOT EXISTS idx_appointments_status_time ON appointments (status, starts_at_utc);
CREATE INDEX IF NOT EXISTS idx_appointments_slot ON appointments (slot_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_appointment_slots_active_appt'
  ) THEN
    ALTER TABLE appointment_slots
      ADD CONSTRAINT fk_appointment_slots_active_appt
      FOREIGN KEY (active_appointment_id) REFERENCES appointments (id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS appointment_events (
  id BIGSERIAL PRIMARY KEY,
  appointment_id BIGINT NOT NULL REFERENCES appointments (id) ON DELETE CASCADE,
  actor_user_id BIGINT NULL REFERENCES users (id) ON DELETE SET NULL,
  event_type VARCHAR(64) NOT NULL,
  metadata_json JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_appointment_events_appt ON appointment_events (appointment_id, created_at);

CREATE TABLE IF NOT EXISTS booking_requests (
  id BIGSERIAL PRIMARY KEY,
  patient_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  operation VARCHAR(20) NOT NULL CHECK (operation IN ('BOOK', 'RESCHEDULE')),
  idempotency_key VARCHAR(128) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('IN_PROGRESS', 'COMMITTED')),
  response_status INTEGER NULL,
  response_body_json JSONB NULL,
  appointment_id BIGINT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_booking_requests_idempotency UNIQUE (patient_id, operation, idempotency_key)
);

CREATE TABLE IF NOT EXISTS email_outbox (
  id BIGSERIAL PRIMARY KEY,
  template VARCHAR(64) NOT NULL,
  recipient_email VARCHAR(255) NOT NULL,
  subject VARCHAR(255) NOT NULL,
  payload_json JSONB NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_owner VARCHAR(128) NULL,
  lease_expires_at_utc TIMESTAMPTZ NULL,
  last_error TEXT NULL,
  sent_at_utc TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_outbox_due ON email_outbox (status, next_attempt_at_utc, lease_expires_at_utc);
