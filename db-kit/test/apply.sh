#!/bin/bash
# Rebuild the test database from scratch and apply every migration in order.
cd "$(dirname "$0")/.."
TMP=${TMP:-$(mktemp -d)}
psql -q -d postgres -c 'drop database if exists recon' -c 'create database recon' 2>&1
psql -q -v ON_ERROR_STOP=1 -d recon -f migrations/0001_roles_and_extensions.sql 2>&1 | head -20
for f in test/00_stub_auth.sql migrations/0002_enums.sql migrations/0003_auth_constraints.sql migrations/0004_reference_tables.sql migrations/0005_ingestion_tables.sql migrations/0006_records.sql migrations/0007_matching.sql migrations/0008_exceptions.sql migrations/0009_audit_and_ops.sql migrations/0010_guards.sql migrations/0011_indexes.sql migrations/0012_rls_and_grants.sql migrations/0013_ui_contract.sql; do
  (echo "SET ROLE recon_owner;"; cat $f) > $TMP/step.sql
  out=$(psql -q -v ON_ERROR_STOP=1 -d recon -f $TMP/step.sql 2>&1)
  if [ -n "$out" ]; then echo "== $f"; echo "$out" | head -15; fi
done
echo "tables: $(psql -d recon -tAc "select count(*) from information_schema.tables where table_schema='public'")"
