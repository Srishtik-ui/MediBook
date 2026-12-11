ALTER TABLE doctor_profiles
  ADD COLUMN IF NOT EXISTS consultation_fee_inr INTEGER NOT NULL DEFAULT 500;

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS consultation_fee_inr INTEGER NOT NULL DEFAULT 500;

UPDATE doctor_profiles
SET consultation_fee_inr = 500
WHERE consultation_fee_inr <> 500;

UPDATE appointments
SET consultation_fee_inr = 500
WHERE consultation_fee_inr <> 500;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_doctor_profiles_consultation_fee_inr'
  ) THEN
    ALTER TABLE doctor_profiles
      ADD CONSTRAINT chk_doctor_profiles_consultation_fee_inr CHECK (consultation_fee_inr = 500);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_appointments_consultation_fee_inr'
  ) THEN
    ALTER TABLE appointments
      ADD CONSTRAINT chk_appointments_consultation_fee_inr CHECK (consultation_fee_inr = 500);
  END IF;
END $$;
