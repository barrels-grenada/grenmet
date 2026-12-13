#!/usr/bin/env bash
# Weather database: the owner role (WXPRODUCTS_DB_USER) keeps migrations; the API and worker
# connect as the separate runtime login FASTAPI_DB_USER (#3420). That login is created by
# grant-api-runtime.sh; here it only receives DML on the weather database. Because it owns
# nothing it cannot ALTER a table or DISABLE TRIGGER, so the append-only guards hold.
# Additive and idempotent; never rotates a password, never changes ownership.
set -euo pipefail
# Single source of truth (the integration test reads these two lines).
WX_TRAIL_TABLES="public.authored_product_revisions public.aviation_draft_revisions public.tropical_system_changes"
WX_VERSION_TABLE="public.wxproducts_alembic_version"
WX_LEGACY_VERSION_TABLE="drizzle.__drizzle_migrations"
: "${POSTGRES_USER:?}" "${WXPRODUCTS_DB_NAME:?}" "${WXPRODUCTS_DB_USER:?}" "${FASTAPI_DB_USER:?}"
for name in "$WXPRODUCTS_DB_NAME" "$WXPRODUCTS_DB_USER" "$FASTAPI_DB_USER"; do
  [[ "$name" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]] || { echo "Names must be SQL identifiers" >&2; exit 1; }
done
[[ "$FASTAPI_DB_USER" != "$POSTGRES_USER" && "$FASTAPI_DB_USER" != "$WXPRODUCTS_DB_USER" ]] || {
  echo "Weather runtime role must differ from the administrator and the weather owner" >&2; exit 1;
}
if ! psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$WXPRODUCTS_DB_NAME" \
  --set=runtime_role="$FASTAPI_DB_USER" --set=owner_role="$WXPRODUCTS_DB_USER" \
  --set=trail_tables="${WX_TRAIL_TABLES// /,}" --set=version_table="$WX_VERSION_TABLE" \
  --set=legacy_version_table="$WX_LEGACY_VERSION_TABLE" \
  >/dev/null 2>&1 <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(73190508);
SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'runtime_role') AS role_exists \gset
\if :role_exists
\else
  DO $$ BEGIN RAISE EXCEPTION 'Runtime role missing: run grant-api-runtime.sh first'; END $$;
\endif
SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
AND rolcanlogin
AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
AND NOT EXISTS (SELECT 1 FROM pg_database WHERE datdba = r.oid)
AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner = r.oid)
AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relowner = r.oid)
AS safe_runtime FROM pg_roles r WHERE rolname = :'runtime_role' \gset
\if :safe_runtime
\else
  DO $$ BEGIN RAISE EXCEPTION 'Unsafe runtime role; grants rejected'; END $$;
\endif
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'runtime_role') \gexec
SELECT format('GRANT USAGE ON SCHEMA %I TO %I', nspname, :'runtime_role')
FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema' \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO %I', nspname, :'runtime_role')
FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema' \gexec
SELECT format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO %I', nspname, :'runtime_role')
FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema' \gexec
-- Future tables are created by the owner's migrations.
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'owner_role', :'runtime_role') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I GRANT USAGE, SELECT ON SEQUENCES TO %I', :'owner_role', :'runtime_role') \gexec
-- The runtime login never rewrites migration state or the append-only trails.
SELECT to_regclass(:'version_table') IS NOT NULL AS has_version_table \gset
\if :has_version_table
\else
  DO $$ BEGIN RAISE EXCEPTION 'Weather version table missing; migrations must run first'; END $$;
\endif
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON %s FROM %I', t, :'runtime_role')
FROM unnest(ARRAY[:'version_table', :'legacy_version_table']) AS t
WHERE to_regclass(t) IS NOT NULL \gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON %s FROM %I', t, :'runtime_role')
FROM unnest(string_to_array(:'trail_tables', ',')) AS t
WHERE to_regclass(t) IS NOT NULL \gexec
COMMIT;
SQL
then
  echo "Weather runtime grants failed; review role attributes, table ownership and that the weather migrations (wxproducts_alembic_version) ran. No grants committed." >&2
  exit 1
fi
echo "Weather runtime grants applied; owner role ${WXPRODUCTS_DB_USER} keeps migrations"
