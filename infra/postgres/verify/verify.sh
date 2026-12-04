#!/bin/bash
# Acceptance checks for T0.2. Run inside the db container:
#   pnpm db:verify        (= docker compose exec -T db bash /verify/verify.sh)
# Prints PASS or FAIL per check and exits 1 if any check fails. Needs only the container's own
# environment: the RECON_*_PASSWORD variables that Compose passes in.

INIT_SQL="${INIT_SQL:-/docker-entrypoint-initdb.d/01-roles-and-extensions.sql}"
pass=0
fail=0

check() { # name expected actual
  if [ "$2" = "$3" ]; then
    echo "PASS  $1"
    pass=$((pass + 1))
  else
    echo "FAIL  $1"
    echo "        expected: $2"
    echo "        actual:   $3"
    fail=$((fail + 1))
  fi
}

# Superuser over the local socket (the image trusts it). Prints rows unaligned, no headers.
admin() { psql -X -q -tA -v ON_ERROR_STOP=1 -U postgres -d recon -c "$1" 2>&1; }

# Login checks go to the container's own non-loopback address. The image may trust 127.0.0.1,
# which would make a wrong password look acceptable; every other address requires a password.
DB_HOST="${DB_HOST:-$(hostname -i | awk '{print $1}')}"
as_login() { # role password sql
  PGPASSWORD="$2" psql -X -q -tA -v ON_ERROR_STOP=1 -h "$DB_HOST" -U "$1" -d recon -c "$3" 2>&1
}
# Reduces an error message to one word so the check compares something stable.
outcome() {
  case "$1" in
    *"permission denied"*) echo "permission denied" ;;
    *"authentication failed"*) echo "authentication failed" ;;
    *"must be member of role"* | *"permission denied to set role"*) echo "permission denied" ;;
    *ERROR* | *FATAL*) echo "other error: $1" ;;
    *) echo "allowed" ;;
  esac
}

cleanup() { admin "DROP TABLE IF EXISTS public.verify_tmp" >/dev/null; }
trap cleanup EXIT

FLAGS="login=f super=f bypassrls=f createdb=f createrole=f"
LOGIN_FLAGS="login=t super=f bypassrls=f createdb=f createrole=f"
flags_of() {
  admin "SELECT 'login=' || CASE WHEN rolcanlogin THEN 't' ELSE 'f' END
              || ' super=' || CASE WHEN rolsuper THEN 't' ELSE 'f' END
              || ' bypassrls=' || CASE WHEN rolbypassrls THEN 't' ELSE 'f' END
              || ' createdb=' || CASE WHEN rolcreatedb THEN 't' ELSE 'f' END
              || ' createrole=' || CASE WHEN rolcreaterole THEN 't' ELSE 'f' END
         FROM pg_roles WHERE rolname = '$1'"
}
member_of() {
  admin "SELECT coalesce(string_agg(g.rolname, ',' ORDER BY g.rolname), '(none)')
         FROM pg_roles r
         LEFT JOIN pg_auth_members m ON m.member = r.oid
         LEFT JOIN pg_roles g ON g.oid = m.roleid
         WHERE r.rolname = '$1'"
}

echo "== group roles (migration 0001)"
for role in recon_owner recon_api recon_worker recon_readonly; do
  check "$role exists, NOLOGIN, no superuser/bypassrls/createdb/createrole" "$FLAGS" "$(flags_of "$role")"
done
check "pgcrypto extension is installed" "pgcrypto" "$(admin "SELECT extname FROM pg_extension WHERE extname = 'pgcrypto'")"
check "PUBLIC cannot use or create in schema public" "f|f" \
  "$(admin "SELECT has_schema_privilege('public', 'public', 'USAGE') || '|' || has_schema_privilege('public', 'public', 'CREATE')" | sed 's/true/t/g; s/false/f/g')"

echo "== dev login roles"
check_login() { # login group password
  check "$1 exists with login and no elevated flags" "$LOGIN_FLAGS" "$(flags_of "$1")"
  check "$1 is a member of $2 and nothing else" "$2" "$(member_of "$1")"
  check "$1 can connect with its password" "$1" "$(as_login "$1" "$3" "SELECT current_user")"
  check "$1 is refused a wrong password" "authentication failed" "$(outcome "$(as_login "$1" "wrong-password" "SELECT 1")")"
}
check_login recon_api_login recon_api "$RECON_API_PASSWORD"
check_login recon_worker_login recon_worker "$RECON_WORKER_PASSWORD"
check_login recon_readonly_login recon_readonly "$RECON_READONLY_PASSWORD"
check_login recon_owner_login recon_owner "$RECON_OWNER_PASSWORD"

echo "== least privilege"
check "api login cannot create a table in public" "permission denied" \
  "$(outcome "$(as_login recon_api_login "$RECON_API_PASSWORD" "CREATE TABLE public.verify_denied (id int)")")"
check "api login cannot switch to the owner role" "permission denied" \
  "$(outcome "$(as_login recon_api_login "$RECON_API_PASSWORD" "SET ROLE recon_owner")")"

# The pattern T0.4 will rely on: log in as the owner login, SET ROLE recon_owner, create objects.
as_login recon_owner_login "$RECON_OWNER_PASSWORD" \
  "SET ROLE recon_owner; CREATE TABLE public.verify_tmp (id int)" >/dev/null
check "a table made after SET ROLE recon_owner is owned by recon_owner" "recon_owner" \
  "$(admin "SELECT tableowner FROM pg_tables WHERE tablename = 'verify_tmp'")"
check "that new table is invisible to the api login (default privileges)" "permission denied" \
  "$(outcome "$(as_login recon_api_login "$RECON_API_PASSWORD" "SELECT * FROM public.verify_tmp")")"
check "that new table is invisible to the readonly login" "permission denied" \
  "$(outcome "$(as_login recon_readonly_login "$RECON_READONLY_PASSWORD" "SELECT * FROM public.verify_tmp")")"

echo "== idempotence"
rerun="$(psql -X -q -v ON_ERROR_STOP=1 -U postgres -d recon -f "$INIT_SQL" 2>&1)"
check "re-running migration 0001 succeeds" "0" "$([ -n "$(echo "$rerun" | grep -E 'ERROR|FATAL')" ] && echo 1 || echo 0)"
check "re-running 0001 leaves recon_api unchanged" "$FLAGS" "$(flags_of recon_api)"

echo
echo "RESULT: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
