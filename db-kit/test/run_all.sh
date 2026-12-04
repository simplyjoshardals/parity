#!/bin/bash
# Rebuild the scratch database "recon", load the seed, run every check.
# Connection comes from the standard libpq variables: PGHOST, PGPORT, PGUSER, PGPASSWORD.
# The user must be a superuser. WARNING: this DROPS and recreates a database called "recon".
set -e
cd "$(dirname "$0")/.."
export TMP=$(mktemp -d)
bash test/apply.sh
(echo "SET ROLE recon_owner;"; cat migrations/seed_dev.sql) > "$TMP/seed.sql"
psql -q -v ON_ERROR_STOP=1 -d recon -f "$TMP/seed.sql"
echo "seed loaded"
bash test/run_tests.sh
