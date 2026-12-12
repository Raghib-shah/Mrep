-- Leave (Paid Leave + Weather Leave slice, 2026-12-12).
-- Tenant-owned like every other business table (ARC-3): company_id +
-- RLS tenant_isolation, same pattern as 002_rls.sql. Idempotent so it
-- can be applied to an existing database as well as a fresh reset.
CREATE TABLE IF NOT EXISTS leave_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id),
  employee_id UUID NOT NULL REFERENCES users(id),
  type TEXT NOT NULL CHECK (type IN ('PAID','WEATHER')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL CHECK (end_date >= start_date),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  client_id TEXT,
  decided_by UUID REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  decision_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS leave_requests_client_id_unique
  ON leave_requests (company_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leave_company_employee
  ON leave_requests (company_id, employee_id, start_date);
CREATE INDEX IF NOT EXISTS idx_leave_company_status
  ON leave_requests (company_id, status, start_date);

ALTER TABLE leave_requests ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'leave_requests' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON leave_requests
      USING (company_id = app_current_company())
      WITH CHECK (company_id = app_current_company());
  END IF;
END $$;
