-- 004_phone_otp.sql
-- Mandatory phone verification challenges via hashed 6-digit OTP

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ NULL;

CREATE TABLE IF NOT EXISTS phone_otp_challenges (
  id BIGSERIAL PRIMARY KEY,
  phone VARCHAR(30) NOT NULL,
  otp_hash CHAR(64) NOT NULL,
  verification_token_hash CHAR(64) NULL,
  attempts SMALLINT NOT NULL DEFAULT 0,
  max_attempts SMALLINT NOT NULL DEFAULT 5,
  expires_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ NULL,
  consumed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_phone_otp_phone_created
  ON phone_otp_challenges (phone, created_at DESC);
