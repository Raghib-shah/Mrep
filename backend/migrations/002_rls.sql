-- Row Level Security (ARC-3): tenant isolation enforced by the database itself.
-- The API sets app.current_company_id on every session (SET LOCAL);
-- Super Admin sessions leave it unset and use the bypass below only for
-- company/plan management. Application checks remain the first line.
ALTER TABLE policy_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE doctors ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinics ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE tour_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE tour_plan_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_gaps ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;

-- Helper: current tenant from session setting (empty = no tenant / platform context).
-- Policies below use it; the app role must SET LOCAL app.current_company_id = '<uuid>' per request.
CREATE OR REPLACE FUNCTION app_current_company() RETURNS UUID LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.current_company_id', true), '')::UUID;
$$;

-- One policy per tenant table: rows visible only inside the current company.
-- (Super Admin bypass: app role with BYPASSRLS is NOT granted; instead the
--  platform service uses a separate privileged connection for company admin.)
DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['policy_versions','employee_requests','devices','doctors','clinics','clinic_requests','tour_plans','tour_plan_entries','plan_changes','attendance','visits','tracking_points','tracking_gaps','notifications']
  LOOP
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (company_id = app_current_company()) WITH CHECK (company_id = app_current_company())', t);
  END LOOP;
END $$;
-- users: a user sees rows in their own company only.
-- (An earlier version also had `OR id = app_current_company()::UUID`, which
-- compared a USER id to a COMPANY id — always false, so it was dead. It was
-- removed in Step 2. Super Admin rows (company_id NULL) are reached only via
-- the privileged platform connection, never through a tenant session.)
CREATE POLICY tenant_isolation ON users USING (company_id = app_current_company());
-- audit_logs: company-scoped; platform rows (company_id NULL) are never visible to tenants.
CREATE POLICY tenant_isolation ON audit_logs USING (company_id = app_current_company());

-- Append-only audit log: forbid UPDATE/DELETE for the app role.
CREATE OR REPLACE FUNCTION forbid_audit_mutation() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END $$;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_audit_mutation();
