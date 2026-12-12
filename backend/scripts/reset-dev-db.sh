#!/usr/bin/env bash
# Reset the LOCAL M-REP dev database (mrep_dev) to a clean slate:
# drop + recreate, apply backend/migrations/*.sql, re-apply the
# mrep_app / mrep_platform grants. LOCAL DEV ONLY — never run this
# against a shared or production database.
#
# Usage:  ./scripts/reset-dev-db.sh --yes
# Roles are created if missing (passwords from ../../.env.local);
# existing role passwords are left untouched.
set -euo pipefail

if [ "${1:-}" != "--yes" ]; then
  echo "Refusing: pass --yes to drop and recreate the local mrep_dev database." >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BACKEND="$ROOT/backend"
ENV_FILE="$ROOT/.env.local"
if [ ! -f "$ENV_FILE" ]; then echo "Missing $ENV_FILE" >&2; exit 1; fi
# shellcheck disable=SC1090
set -a; . "$ENV_FILE"; set +a

STAGE="$(mktemp -d)"
cp "$BACKEND"/migrations/*.sql "$STAGE/"
chmod 755 "$STAGE"; chmod 644 "$STAGE"/*.sql

PSQL="sudo -u postgres psql"
$PSQL -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mrep_app') THEN
    CREATE ROLE mrep_app LOGIN PASSWORD '${MREP_APP_PASSWORD}';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mrep_platform') THEN
    CREATE ROLE mrep_platform LOGIN BYPASSRLS PASSWORD '${MREP_PLATFORM_PASSWORD}';
  END IF;
END \$\$;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
  WHERE datname = 'mrep_dev' AND pid <> pg_backend_pid();
DROP DATABASE IF EXISTS mrep_dev;
CREATE DATABASE mrep_dev;
REVOKE ALL ON DATABASE mrep_dev FROM PUBLIC;
GRANT CONNECT ON DATABASE mrep_dev TO mrep_app, mrep_platform;
SQL
$PSQL -v ON_ERROR_STOP=1 -d mrep_dev -f "$STAGE/001_init.sql" > /dev/null
$PSQL -v ON_ERROR_STOP=1 -d mrep_dev -f "$STAGE/002_rls.sql" > /dev/null
$PSQL -v ON_ERROR_STOP=1 -d mrep_dev -f "$STAGE/003_attendance_anomaly.sql" > /dev/null
$PSQL -v ON_ERROR_STOP=1 -d mrep_dev -f "$STAGE/004_device_key_metadata.sql" > /dev/null
$PSQL -v ON_ERROR_STOP=1 -d mrep_dev -f "$STAGE/005_leave_requests.sql" > /dev/null
$PSQL -v ON_ERROR_STOP=1 -d mrep_dev <<SQL
GRANT USAGE ON SCHEMA public TO mrep_app, mrep_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mrep_app, mrep_platform;
GRANT EXECUTE ON FUNCTION app_current_company() TO mrep_app, mrep_platform;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mrep_app, mrep_platform;
SQL
rm -rf "$STAGE"
echo "mrep_dev reset: migrations applied, grants in place."
