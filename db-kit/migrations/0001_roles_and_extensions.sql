-- 0001: run ONCE by a superuser / infrastructure step, not by the application.
-- Creates group roles (NOLOGIN). Real environments add LOGIN roles that inherit
-- from these, with passwords supplied by infrastructure, never by a migration.

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- required by pg-boss; harmless here

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'recon_owner')    THEN CREATE ROLE recon_owner    NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'recon_api')      THEN CREATE ROLE recon_api      NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'recon_worker')   THEN CREATE ROLE recon_worker   NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'recon_readonly') THEN CREATE ROLE recon_readonly NOLOGIN; END IF;
END $$;

-- recon_owner owns every object and is the only role that runs migrations.
-- None of the runtime roles may own tables, create objects, or bypass RLS.
ALTER ROLE recon_api      NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
ALTER ROLE recon_worker   NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
ALTER ROLE recon_readonly NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
ALTER ROLE recon_owner    NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO recon_owner;
GRANT USAGE ON SCHEMA public TO recon_api, recon_worker, recon_readonly;

-- Objects created by recon_owner are invisible to everyone until explicitly granted.
ALTER DEFAULT PRIVILEGES FOR ROLE recon_owner IN SCHEMA public REVOKE ALL ON TABLES    FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE recon_owner IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE recon_owner IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC;
