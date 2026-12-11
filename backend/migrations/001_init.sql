-- M-REP schema — PostgreSQL 16 + PostGIS. Apply in order: 001_init.sql, 002_rls.sql
-- Every tenant-owned table carries company_id (ARC-3).
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL, legal_name TEXT, country TEXT NOT NULL DEFAULT 'PK',
  timezone TEXT NOT NULL DEFAULT 'Asia/Karachi', address TEXT, industry TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'GROWTH', user_limit INT NOT NULL DEFAULT 50,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PENDING','ACTIVE','SUSPENDED','ARCHIVED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE policy_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  version INT NOT NULL, effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  settings JSONB NOT NULL, created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, version)
);
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID REFERENCES companies(id),
  login_id TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN','COMPANY_ADMIN','MD','GM','RSM','ASM','MR')),
  phone TEXT, territory TEXT, region TEXT, manager_id UUID REFERENCES users(id),
  state TEXT NOT NULL DEFAULT 'ACCOUNT_CREATED',
  must_change_password BOOLEAN NOT NULL DEFAULT false,
  temp_password_hash TEXT, temp_password_expires_at TIMESTAMPTZ, temp_password_used BOOLEAN NOT NULL DEFAULT false,
  failed_attempts INT NOT NULL DEFAULT 0, locked_until TIMESTAMPTZ, joining_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE employee_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL, phone TEXT NOT NULL, role TEXT NOT NULL, territory TEXT, region TEXT,
  manager_id UUID REFERENCES users(id), joining_date DATE NOT NULL, duty_schedule TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING', requested_by UUID NOT NULL REFERENCES users(id),
  decided_by UUID REFERENCES users(id), decision_reason TEXT, login_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  user_id UUID NOT NULL REFERENCES users(id), public_key TEXT NOT NULL,
  model TEXT, os TEXT, os_version TEXT, platform TEXT NOT NULL CHECK (platform IN ('android','ios')),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','BLOCKED')),
  attestation JSONB, auto_recoveries_30d INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX devices_one_active_per_user ON devices (user_id) WHERE status = 'APPROVED';
CREATE TABLE doctors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL, specialization TEXT NOT NULL, qualification TEXT, contact TEXT,
  doctor_class CHAR(1) NOT NULL CHECK (doctor_class IN ('A','B','C')),
  territory TEXT, assigned_mr_id UUID REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE clinics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  doctor_id UUID NOT NULL REFERENCES doctors(id), name TEXT NOT NULL, address TEXT NOT NULL,
  location GEOGRAPHY(Point, 4326) NOT NULL, radius_m INT,
  working_days TEXT[], visiting_hours TEXT, territory TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE clinic_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  doctor_id UUID REFERENCES doctors(id), doctor_name TEXT NOT NULL, specialization TEXT NOT NULL,
  doctor_class CHAR(1) NOT NULL, clinic_name TEXT NOT NULL, address TEXT NOT NULL,
  readings JSONB NOT NULL, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
  signboard_photo_key TEXT, radius_requested INT,
  status TEXT NOT NULL DEFAULT 'PENDING', requested_by UUID NOT NULL REFERENCES users(id),
  decided_by UUID REFERENCES users(id), decision_reason TEXT, clinic_id UUID REFERENCES clinics(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE tour_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  employee_id UUID NOT NULL REFERENCES users(id), month TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT', created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, month)
);
CREATE TABLE tour_plan_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  plan_id UUID NOT NULL REFERENCES tour_plans(id), date DATE NOT NULL,
  start_time TIME NOT NULL, end_time TIME NOT NULL,
  doctor_id UUID NOT NULL REFERENCES doctors(id), clinic_id UUID NOT NULL REFERENCES clinics(id),
  purpose TEXT, priority CHAR(1) NOT NULL DEFAULT 'B', status TEXT NOT NULL DEFAULT 'PLANNED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE plan_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  plan_id UUID NOT NULL REFERENCES tour_plans(id), entry_id UUID, changed_by UUID NOT NULL REFERENCES users(id),
  old_value TEXT, new_value TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE attendance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  employee_id UUID NOT NULL REFERENCES users(id), date DATE NOT NULL, client_id TEXT,
  start_time TIMESTAMPTZ, end_time TIMESTAMPTZ, start_location GEOGRAPHY(Point, 4326),
  end_location GEOGRAPHY(Point, 4326), late BOOLEAN NOT NULL DEFAULT false,
  early_departure BOOLEAN NOT NULL DEFAULT false, auto_closed BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'OPEN', policy_version INT NOT NULL,
  device_time TIMESTAMPTZ, server_time TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, date)
);
CREATE TABLE visits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  employee_id UUID NOT NULL REFERENCES users(id), doctor_id UUID NOT NULL REFERENCES doctors(id),
  clinic_id UUID NOT NULL REFERENCES clinics(id), plan_entry_id UUID REFERENCES tour_plan_entries(id),
  client_id TEXT, status TEXT NOT NULL DEFAULT 'PROVISIONAL', verdict TEXT NOT NULL DEFAULT 'PROVISIONAL',
  reasons TEXT[] NOT NULL DEFAULT '{}',
  start_time TIMESTAMPTZ NOT NULL, end_time TIMESTAMPTZ,
  device_start_time TIMESTAMPTZ, device_end_time TIMESTAMPTZ,
  readings JSONB NOT NULL DEFAULT '[]', end_readings JSONB NOT NULL DEFAULT '[]',
  distance_m DOUBLE PRECISION, accuracy_m DOUBLE PRECISION, duration_minutes DOUBLE PRECISION,
  policy_version INT NOT NULL, server_time TIMESTAMPTZ NOT NULL,
  outside_duty_reason TEXT, unplanned_reason TEXT, dcr JSONB,
  review_requested BOOLEAN NOT NULL DEFAULT false, review_note TEXT,
  reviewed_by UUID REFERENCES users(id), review_decision TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX visits_client_id_unique ON visits (company_id, client_id) WHERE client_id IS NOT NULL;
CREATE TABLE tracking_points (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  employee_id UUID NOT NULL REFERENCES users(id), client_id TEXT,
  location GEOGRAPHY(Point, 4326) NOT NULL, accuracy DOUBLE PRECISION, mock BOOLEAN NOT NULL DEFAULT false,
  battery_pct INT, timestamp TIMESTAMPTZ NOT NULL, server_time TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE tracking_gaps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  employee_id UUID NOT NULL REFERENCES users(id), date DATE NOT NULL,
  gap_start TIMESTAMPTZ NOT NULL, gap_end TIMESTAMPTZ NOT NULL, minutes INT NOT NULL, reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID REFERENCES companies(id),
  actor_id UUID NOT NULL, actor_role TEXT, action TEXT NOT NULL,
  entity_type TEXT NOT NULL, entity_id UUID NOT NULL,
  old_value TEXT, new_value TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Append-only: no UPDATE/DELETE on audit_logs (enforced in 002_rls.sql via trigger).
CREATE TABLE notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID NOT NULL REFERENCES companies(id),
  user_id UUID NOT NULL REFERENCES users(id), title TEXT NOT NULL, body TEXT NOT NULL,
  type TEXT NOT NULL, read BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE refresh_tokens (
  token TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id),
  expires_at TIMESTAMPTZ NOT NULL, revoked BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id),
  result JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_users_company ON users (company_id);
CREATE INDEX idx_visits_company_employee ON visits (company_id, employee_id, start_time);
CREATE INDEX idx_attendance_company_employee ON attendance (company_id, employee_id, date);
CREATE INDEX idx_tracking_company_employee ON tracking_points (company_id, employee_id, timestamp);
CREATE INDEX idx_audit_company_created ON audit_logs (company_id, created_at);
