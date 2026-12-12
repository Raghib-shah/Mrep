-- Device-signature protocol: store how the approved device key was
-- registered. public_key is base64 SubjectPublicKeyInfo DER for an
-- EC P-256 key; key_algorithm is 'ES256'; key_storage is 'hardware'
-- (Keystore / Secure Enclave) or 'software'. Nullable so legacy rows
-- (registered before key validation, with stub keys) remain loadable —
-- the server rejects their field actions as DEVICE_KEY_INVALID until
-- the device is replaced. Idempotent: safe on an existing database
-- as well as a fresh reset.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS key_algorithm TEXT;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS key_storage TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_key_algorithm_check') THEN
    ALTER TABLE devices ADD CONSTRAINT devices_key_algorithm_check
      CHECK (key_algorithm IS NULL OR key_algorithm = 'ES256');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_key_storage_check') THEN
    ALTER TABLE devices ADD CONSTRAINT devices_key_storage_check
      CHECK (key_storage IS NULL OR key_storage IN ('hardware', 'software'));
  END IF;
END $$;
