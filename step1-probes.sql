-- M-REP Step 1 — seed + RLS cross-tenant probes.
-- Run in two parts:
--   Part A (seed) as the postgres superuser/owner (bypasses RLS by design).
--   Part B (probes) as the mrep_app role (no BYPASSRLS) with
--   SET LOCAL app.current_company_id = '<company uuid>' per probe.
-- All UUIDs are fixed so probes can reference them exactly.

-- ============ PART A: SEED (run as postgres owner) ============
BEGIN;
INSERT INTO companies (id, name, legal_name, country, timezone, industry, plan, user_limit, status)
VALUES
 ('11111111-1111-1111-1111-111111111111','Nova Pharma','Nova Pharma (Pvt) Ltd','PK','Asia/Karachi','Pharma','GROWTH',50,'ACTIVE'),
 ('22222222-2222-2222-2222-222222222222','MediCare Ltd','MediCare Ltd','PK','Asia/Karachi','Pharma','GROWTH',50,'ACTIVE')
ON CONFLICT (id) DO NOTHING;

INSERT INTO users (id, company_id, login_id, password_hash, name, role, state)
VALUES
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111','admin.nova','x','Admin Nova','COMPANY_ADMIN','ACTIVE'),
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','11111111-1111-1111-1111-111111111111','mr.ali','x','Ali MR','MR','ACTIVE'),
 ('cccccccc-cccc-cccc-cccc-cccccccccccc','22222222-2222-2222-2222-222222222222','admin.medicare','x','Admin MediCare','COMPANY_ADMIN','ACTIVE')
ON CONFLICT (login_id) DO NOTHING;

INSERT INTO doctors (id, company_id, name, specialization, doctor_class, territory, assigned_mr_id, status)
VALUES
 ('d1111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111','Dr A1','Cardiology','A','Clifton','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','ACTIVE'),
 ('d1222222-2222-2222-2222-222222222222','11111111-1111-1111-1111-111111111111','Dr A2','Dermatology','B','Gulshan','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','ACTIVE'),
 ('d1333333-3333-3333-3333-333333333333','22222222-2222-2222-2222-222222222222','Dr B1','Neurology','A','Saddar',NULL,'ACTIVE')
ON CONFLICT (id) DO NOTHING;

INSERT INTO clinics (id, company_id, doctor_id, name, address, location, radius_m, status)
VALUES
 ('c1111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111','d1111111-1111-1111-1111-111111111111','Clinic A1','Clifton, Karachi', ST_GeogFromText('SRID=4326;POINT(67.0010 24.8607)'), 40, 'ACTIVE'),
 ('c1222222-2222-2222-2222-222222222222','22222222-2222-2222-2222-222222222222','d1333333-3333-3333-3333-333333333333','Clinic B1','Saddar, Karachi', ST_GeogFromText('SRID=4326;POINT(67.0300 24.8600)'), 40, 'ACTIVE')
ON CONFLICT (id) DO NOTHING;

INSERT INTO visits (id, company_id, employee_id, doctor_id, clinic_id, status, verdict, start_time, readings, policy_version, server_time)
VALUES
 ('e1111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','d1111111-1111-1111-1111-111111111111','c1111111-1111-1111-1111-111111111111','VERIFIED','VERIFIED','2026-12-11 10:00:00+05','[]',1, now()),
 ('e1222222-2222-2222-2222-222222222222','22222222-2222-2222-2222-222222222222','cccccccc-cccc-cccc-cccc-cccccccccccc','d1333333-3333-3333-3333-333333333333','c1222222-2222-2222-2222-222222222222','VERIFIED','VERIFIED','2026-12-11 10:00:00+05','[]',1, now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO audit_logs (company_id, actor_id, actor_role, action, entity_type, entity_id)
VALUES ('11111111-1111-1111-1111-111111111111','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','COMPANY_ADMIN','STEP1_SEED','company','11111111-1111-1111-1111-111111111111');
COMMIT;

-- ============ PART B: PROBES (run as mrep_app, one txn per probe) ============
-- P1  tenant A lists doctors            -> expect 2 rows (A1, A2)
--     SET LOCAL app.current_company_id='11111111-1111-1111-1111-111111111111';
--     SELECT id, name FROM doctors ORDER BY name;
-- P2  tenant A asks for company B rows  -> expect 0 rows
--     SELECT count(*) FROM doctors WHERE company_id='22222222-2222-2222-2222-222222222222';
-- P3  tenant A joins doctors->clinics   -> expect 1 row (A1/Clinic A1 only)
--     SELECT d.name, c.name FROM doctors d JOIN clinics c ON c.doctor_id=d.id;
-- P4  tenant A reads Dr B1 by exact id  -> expect 0 rows
--     SELECT * FROM doctors WHERE id='d1333333-3333-3333-3333-333333333333';
-- P5  tenant A inserts a company-B doctor -> expect ERROR (new row violates row-level security policy)
--     INSERT INTO doctors (company_id,name,specialization,doctor_class) VALUES ('22222222-2222-2222-2222-222222222222','Dr Evil','X','C');
-- P6  tenant A inserts a company-A doctor -> expect 1 row inserted (then cleaned up by owner)
--     INSERT INTO doctors (company_id,name,specialization,doctor_class) VALUES ('11111111-1111-1111-1111-111111111111','Dr A3','Pediatrics','C') RETURNING id;
-- P7  no tenant set                      -> expect 0 rows on every tenant table
--     SET LOCAL app.current_company_id='';
--     SELECT count(*) FROM doctors; SELECT count(*) FROM visits;
-- P8  tenant A updates Dr B1 by exact id -> expect 0 rows affected
--     UPDATE doctors SET name='HACKED' WHERE id='d1333333-3333-3333-3333-333333333333';
-- P9  audit append-only (tenant A): insert own-company row OK, then UPDATE/DELETE -> expect ERROR 'audit_logs is append-only'
-- P10 tenant A lists users               -> expect 2 rows (admin.nova, mr.ali), NOT admin.medicare
--     SELECT login_id FROM users ORDER BY login_id;
-- P11 owner (postgres) sees everything   -> expect 3 doctors, 2 clinics, 2 visits (RLS bypass is the intended privileged platform path)
-- P12 PostGIS: ST_Distance between the two clinics is > 40 m and ST_DWithin(...,40) is false
--     SELECT round(ST_Distance(c1.location, c2.location)::numeric,1) AS dist_m,
--            ST_DWithin(c1.location, c2.location, 40) AS within_40m
--     FROM clinics c1, clinics c2
--     WHERE c1.id='c1111111-1111-1111-1111-111111111111' AND c2.id='c1222222-2222-2222-2222-222222222222';
