-- HARDENING (2026-12-12): manager-visible anomaly reasons on attendance
-- (impossible travel / GPS-vs-network mismatch). Idempotent so it can be
-- applied to an existing database as well as a fresh reset.
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS anomaly_reasons TEXT[] NOT NULL DEFAULT '{}';
