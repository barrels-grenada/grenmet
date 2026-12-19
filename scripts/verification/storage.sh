#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${STORAGE_TEST_POSTGRES_URL:?Set an explicit disposable PostgreSQL admin URL}"
command -v psql >/dev/null || { echo 'Install the PostgreSQL client (psql) before storage verification.' >&2; exit 1; }
export RUNTIME_ROLE_TEST_REQUIRED=true
pnpm --filter @barrelsgd/api-client build
node --test apps/web/cms/scripts/storage.integration.test.mjs scripts/production/runtime-role.integration.test.mjs scripts/production/wxproducts-runtime-role.integration.test.mjs
# The editorial suite owns a UUID schema on this disposable instance. Override
# inherited CMS configuration and invoke Vitest directly: acceptance cannot cache.
CMS_TEST_DATABASE_URL="$STORAGE_TEST_POSTGRES_URL" \
  pnpm --filter @barrelsgd/web-cms exec vitest run src/editorial.integration.test.ts
# The other two CMS database suites (#4344). The newsletter feed reads in a UUID
# schema of its own. The publication-log rollback resets a whole database and
# refuses any name without the cms_scratch_ prefix, so it gets a scratch database.
CMS_TEST_DATABASE_URL="$STORAGE_TEST_POSTGRES_URL" \
  pnpm --filter @barrelsgd/web-cms exec vitest run src/lib/newsletter-feed.integration.test.ts
scratch="cms_scratch_$$"
psql "$STORAGE_TEST_POSTGRES_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE $scratch"
trap 'psql "$STORAGE_TEST_POSTGRES_URL" -c "DROP DATABASE IF EXISTS $scratch" >/dev/null 2>&1 || true' EXIT
CMS_TEST_DATABASE_URL="${STORAGE_TEST_POSTGRES_URL%/*}/$scratch" \
  pnpm --filter @barrelsgd/web-cms exec vitest run src/lib/publication-log-rollback.test.ts
