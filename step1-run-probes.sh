#!/bin/bash
# Step 1 RLS probes — run as mrep_app (no BYPASSRLS). Each probe prints a label + result.
set -u
export PGPASSWORD=$(grep MREP_APP_PASSWORD /home/hatch/workspace/m-rep/.env.local | cut -d= -f2)
PSQL="psql -h localhost -U mrep_app -d mrep_dev -v ON_ERROR_STOP=0 -At -F ' | '"
A=11111111-1111-1111-1111-111111111111
B=22222222-2222-2222-2222-222222222222
DRB1=d1333333-3333-3333-3333-333333333333

run() { echo "== $1 =="; eval "$2"; echo; }

run "P0 version + PostGIS" \
  "$PSQL -c \"SELECT version()\" -c \"SELECT PostGIS_Version();\" -c \"SELECT count(*) FROM pg_tables WHERE schemaname='public';\""

run "P1 tenant A lists doctors (expect 2: Dr A1, Dr A2)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; SELECT name FROM doctors ORDER BY name; COMMIT;\""

run "P2 tenant A counts company-B doctors (expect 0)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; SELECT count(*) FROM doctors WHERE company_id='$B'; COMMIT;\""

run "P3 tenant A joins doctors->clinics (expect 1 row: Dr A1/Clinic A1)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; SELECT d.name, c.name FROM doctors d JOIN clinics c ON c.doctor_id=d.id; COMMIT;\""

run "P4 tenant A reads Dr B1 by exact id (expect 0 rows)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; SELECT count(*) FROM doctors WHERE id='$DRB1'; COMMIT;\""

run "P5 tenant A INSERTs company-B doctor (expect ERROR: violates row-level security)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; INSERT INTO doctors (company_id,name,specialization,doctor_class) VALUES ('$B','Dr Evil','X','C'); COMMIT;\""

run "P6 tenant A INSERTs company-A doctor (expect 1 row inserted)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; INSERT INTO doctors (company_id,name,specialization,doctor_class) VALUES ('$A','Dr A3','Pediatrics','C') RETURNING name; COMMIT;\""

run "P7 no tenant set: doctors + visits counts (expect 0, 0)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id=''; SELECT count(*) FROM doctors; SELECT count(*) FROM visits; COMMIT;\""

run "P8 tenant A UPDATEs Dr B1 by exact id (expect 0 rows / UPDATE 0)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; UPDATE doctors SET name='HACKED' WHERE id='$DRB1'; COMMIT;\""

run "P9a tenant A INSERTs own-company audit row (expect 1 row)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; INSERT INTO audit_logs (company_id,actor_id,action,entity_type,entity_id) VALUES ('$A','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','STEP1_PROBE','doctor','$DRB1') RETURNING id; COMMIT;\""

run "P9b tenant A UPDATEs an audit row (expect ERROR: append-only)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; UPDATE audit_logs SET action='TAMPER' WHERE company_id='$A'; COMMIT;\""

run "P9c tenant A DELETEs an audit row (expect ERROR: append-only)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; DELETE FROM audit_logs WHERE company_id='$A'; COMMIT;\""

run "P10 tenant A lists users (expect 2: admin.nova, mr.ali)" \
  "$PSQL -c \"BEGIN; SET LOCAL app.current_company_id='$A'; SELECT login_id FROM users ORDER BY login_id; COMMIT;\""

run "P11 owner (postgres) sees everything (expect doctors 3+1, clinics 2, visits 2)" \
  "su postgres -c \"psql -d mrep_dev -At -c 'SELECT count(*) FROM doctors;' -c 'SELECT count(*) FROM clinics;' -c 'SELECT count(*) FROM visits;'\""

run "P12 PostGIS: distance between Clinic A1 and Clinic B1 (expect >40m, within_40m=false)" \
  "$PSQL -c \"SELECT round(ST_Distance(c1.location, c2.location)::numeric,1) AS dist_m, ST_DWithin(c1.location, c2.location, 40) AS within_40m FROM clinics c1, clinics c2 WHERE c1.id='c1111111-1111-1111-1111-111111111111' AND c2.id='c1222222-2222-2222-2222-222222222222';\""
