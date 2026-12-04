#!/bin/bash
# DEVELOPMENT ONLY. Creates the LOGIN roles that inherit from the NOLOGIN group roles made by
# 01-roles-and-extensions.sql (DATA_MODEL.md 4.1: "Real environments add LOGIN roles that inherit
# from these, with passwords supplied by infrastructure, never by a migration").
#
# The official postgres image runs this once, as the superuser, on an EMPTY data directory.
# It runs the file if it is executable and sources it if not, so do not use `exit` here and do
# not rely on the shebang. Passwords come from the container environment (see .env.example).

: "${RECON_API_PASSWORD:?RECON_API_PASSWORD is not set. Copy .env.example to .env}"
: "${RECON_WORKER_PASSWORD:?RECON_WORKER_PASSWORD is not set. Copy .env.example to .env}"
: "${RECON_READONLY_PASSWORD:?RECON_READONLY_PASSWORD is not set. Copy .env.example to .env}"
: "${RECON_OWNER_PASSWORD:?RECON_OWNER_PASSWORD is not set. Copy .env.example to .env}"

# Passwords reach SQL through psql variables (:'name' quotes them safely), never by building the
# statement in shell. Safe to re-run: a role that already exists is left alone.
psql -v ON_ERROR_STOP=1 --no-psqlrc --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v api_pw="$RECON_API_PASSWORD" \
  -v worker_pw="$RECON_WORKER_PASSWORD" \
  -v readonly_pw="$RECON_READONLY_PASSWORD" \
  -v owner_pw="$RECON_OWNER_PASSWORD" <<'SQL'
SELECT format(
         'CREATE ROLE %I LOGIN PASSWORD %L IN ROLE %I NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS',
         r.login_role, r.pw, r.group_role)
FROM (VALUES
  ('recon_api_login',      :'api_pw',      'recon_api'),
  ('recon_worker_login',   :'worker_pw',   'recon_worker'),
  ('recon_readonly_login', :'readonly_pw', 'recon_readonly'),
  ('recon_owner_login',    :'owner_pw',    'recon_owner')
) AS r(login_role, pw, group_role)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.login_role)
\gexec
SQL
