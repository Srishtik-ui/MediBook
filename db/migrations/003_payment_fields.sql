ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS payment_status VARCHAR(24) NOT NULL DEFAULT 'PAID',
  ADD COLUMN IF NOT EXISTS payment_method VARCHAR(24) NOT NULL DEFAULT 'UPI',
  ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(64) NULL,
  ADD COLUMN IF NOT EXISTS paid_at_utc TIMESTAMPTZ NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_appointments_payment_status'
  ) THEN
    ALTER TABLE appointments
      ADD CONSTRAINT chk_appointments_payment_status
      CHECK (payment_status IN ('PAID', 'PAY_AT_CLINIC', 'REFUNDED'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_appointments_payment_method'
  ) THEN
    ALTER TABLE appointments
      ADD CONSTRAINT chk_appointments_payment_method
      CHECK (payment_method IN ('UPI', 'CARD', 'NETBANKING', 'PAY_AT_CLINIC'));
  END IF;
END $$;
