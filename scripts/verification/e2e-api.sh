#!/usr/bin/env bash
# The API that the browser journeys talk to (.github/workflows/e2e.yml, and
# locally: docs/web/development.md, "Browser journeys").
#
#   scripts/verification/e2e-api.sh prepare   # migrate, then seed what the journeys need
#   scripts/verification/e2e-api.sh serve     # run uvicorn in the foreground on :8000
#
# `prepare` runs the same prestart script the API container runs (migrations,
# the sign-in catalogue, the first superuser) and then the Babydoll bookings
# seed, the two HR accounts (scripts/seed_e2e_hr.py), the CAP approval policy
# (scripts/seed_e2e_cap.py), the ops journey's GAA membership and log
# (scripts/seed_e2e_ops.py), the journey account name and the Janitor cleaner
# (scripts/seed_e2e_account.py, scripts/seed_e2e_janitor.py) and the eRegister register database
# (scripts/e2e_wis2.py), so the journeys use the repository's own seed data and
# nothing else.
# Values already in the environment win. The defaults are placeholders for a
# local database, never real credentials, and this script writes no env file.
set -euo pipefail

: "${PROJECT_NAME:=Barrels Grenada (browser journeys)}"
: "${ENVIRONMENT:=local}"
: "${SECRET_KEY:=test-secret-key-min-32-characters-long}"
: "${FIRST_SUPERUSER:=admin@example.com}"
: "${FIRST_SUPERUSER_PASSWORD:=changethis}"
: "${POSTGRES_SERVER:=127.0.0.1}"
: "${POSTGRES_PORT:=5432}"
: "${POSTGRES_USER:=app}"
: "${POSTGRES_PASSWORD:=changethis}"
: "${POSTGRES_DB:=app}"
# Its own Redis database (15), not the dev stack's 0: a dev worker on database 0
# must not pick up this stack's jobs. CI sets REDIS_URL explicitly (its own runner).
: "${REDIS_URL:=redis://127.0.0.1:6379/15}"
: "${EMAILS_FROM_EMAIL:=test@example.com}"
: "${SMTP_HOST:=127.0.0.1}"
# The mail catcher (Mailpit) the journeys read codes from; it does not use TLS.
: "${SMTP_PORT:=1025}"
: "${SMTP_TLS:=false}"
# Single sign-on for the account app, which the sign-up and two-step journey runs
# beside auth (apps/web/auth/playwright.config.ts reads the same variable).
# The secret is random per run and shared with Playwright through the environment:
# the workflow generates it once; locally run
#   export ACCOUNT_SSO_CLIENT_SECRET=$(openssl rand -hex 32)
# before both this script and the journeys. If it is unset here a random one is
# made for this process only, and the account journey will fail to sign in.
if [[ -z "${ACCOUNT_SSO_CLIENT_SECRET:-}" ]]; then
  ACCOUNT_SSO_CLIENT_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
  echo "e2e-api.sh: ACCOUNT_SSO_CLIENT_SECRET was not set; made one for this process. Export one before running the account journey." >&2
fi
: "${ACCOUNT_APP_URL:=http://localhost:3018}"
# Two-step set-up needs a key to store the authenticator secret. A new random
# Fernet key per process (never written anywhere), so no key-shaped value lives
# in the repository. `prepare` and `serve` each make their own; only `serve` uses it.
if [[ -z "${AUTH_TOTP_ENCRYPTION_KEYS:-}" ]]; then
  AUTH_TOTP_ENCRYPTION_KEYS="[\"$(python3 -c 'import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())')\"]"
fi
# The manage link in the seeded profile points at the bookings app under test.
: "${BOOKINGS_APP_URL:=http://localhost:3015}"
# The eRegister journey (apps/web/gaa-admin/e2e): the separate register database
# on the same local server, and a drop directory as the stand-in for the wis2box
# incoming data. Nothing is ever published to a real wis2box or MQTT broker.
# The journey resets the register and drains into the drop, so both are fixed to
# the throwaway ones: an inherited value that differs is refused, never used.
register_default="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_SERVER}:${POSTGRES_PORT}/barrels_e2e_eregister"
drop_default="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/barrels-e2e-wis2-incoming"
if [[ "${PROJECT_NAME}" != *"(browser journeys)"* ]]; then
  echo "e2e-api.sh: refusing PROJECT_NAME='$PROJECT_NAME'; it must name the browser journeys." >&2
  exit 2
fi
for pair in "EREGISTER_DATABASE_URL:$register_default" "WIS2BOX_INCOMING_DIR:$drop_default"; do
  name="${pair%%:*}"
  want="${pair#*:}"
  if [[ -n "${!name:-}" && "${!name}" != "$want" ]]; then
    echo "e2e-api.sh: refusing inherited $name; the journeys use their own throwaway value." >&2
    exit 2
  fi
done
# `pnpm start` creates databases named app and eregister on :5432 for a developer;
# the journeys touch only their own names. `app` is allowed in CI, where the
# workflow's Postgres service is the throwaway one.
if [[ "${POSTGRES_DB}" != grenmet_e2e && ! ( "${CI:-}" != "" && "${POSTGRES_DB}" == app ) ]]; then
  echo "e2e-api.sh: refusing POSTGRES_DB='$POSTGRES_DB'; use a database named grenmet_e2e (docs/web/development.md)." >&2
  exit 2
fi
EREGISTER_DATABASE_URL="$register_default"
WIS2BOX_INCOMING_DIR="$drop_default"
EREGISTER_DB_NAME=barrels_e2e_eregister
# The Janitor Today journey's own janitorial database (apps/pwa/janitor), made by
# scripts/seed_e2e_janitor.py create-database and migrated by prestart. Fixed to the
# throwaway name: an inherited URL is replaced, never used.
JANITORIAL_DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_SERVER}:${POSTGRES_PORT}/barrels_e2e_janitorial"
JANITORIAL_DB_NAME=barrels_e2e_janitorial
export EREGISTER_DATABASE_URL WIS2BOX_INCOMING_DIR EREGISTER_DB_NAME JANITORIAL_DATABASE_URL JANITORIAL_DB_NAME
export PROJECT_NAME ENVIRONMENT SECRET_KEY FIRST_SUPERUSER FIRST_SUPERUSER_PASSWORD \
  POSTGRES_SERVER POSTGRES_PORT POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB \
  REDIS_URL EMAILS_FROM_EMAIL SMTP_HOST SMTP_PORT SMTP_TLS ACCOUNT_SSO_CLIENT_SECRET ACCOUNT_APP_URL \
  AUTH_TOTP_ENCRYPTION_KEYS BOOKINGS_APP_URL

# `prepare` migrates and creates a superuser with a known placeholder password, so
# it only ever runs against a database on this machine.
case "$POSTGRES_SERVER" in
  127.0.0.1 | localhost | ::1) ;;
  *)
    echo "e2e-api.sh: refusing POSTGRES_SERVER='$POSTGRES_SERVER'; only a local database (127.0.0.1, localhost) is allowed." >&2
    exit 2
    ;;
esac
if [[ "$ENVIRONMENT" != local ]]; then
  echo "e2e-api.sh: refusing ENVIRONMENT='$ENVIRONMENT'; only 'local' is allowed." >&2
  exit 2
fi

# Email goes only to a catcher on this machine: Resend is never used here (a
# placeholder key some web apps need at build time must not reach the API) and
# no other SMTP host is accepted, so no mail leaves the runner.
unset RESEND_API_KEY
# The settings are not case-sensitive: a lowercase or mixed-case variable would
# load a key too. Refuse without printing the value. No pipeline: under
# pipefail `env | grep -q` can fail open when env gets SIGPIPE.
resend_key_set=0
while IFS= read -r name; do
  if [[ ${name,,} == resend_api_key && -n ${!name-} ]]; then
    resend_key_set=1
  fi
done < <(compgen -e)
if ((resend_key_set)); then
  echo "e2e-api.sh: a RESEND_API_KEY variable (in some letter case) is set in the environment, so the journeys could send real email. Unset it and run again." >&2
  exit 2
fi
case "$SMTP_HOST" in
  127.0.0.1 | localhost | ::1) ;;
  *)
    echo "e2e-api.sh: refusing SMTP_HOST='$SMTP_HOST'; only a local mail catcher (127.0.0.1, localhost) is allowed." >&2
    exit 2
    ;;
esac

cd "$(dirname "$0")/../../apps/api/fastapi"

# The API also reads RESEND_API_KEY from .env.local (src/email_config.py), and an
# empty value is ignored there, so unsetting it above is not enough: with a key
# in that file the journeys would send real email through Resend (any letter case). Refuse instead.
# Only the key name is searched; the value is never printed.
if [[ -f .env.local ]] && grep -Eiq "^[[:space:]]*(export[[:space:]]+)?RESEND_API_KEY[[:space:]]*=[[:space:]]*[\"']?[^[:space:]\"'#]" .env.local; then
  echo "e2e-api.sh: apps/api/fastapi/.env.local sets RESEND_API_KEY, so the journeys would send real email. Move that file aside (or remove the line) and run again with a clean env file." >&2
  exit 2
fi
run=(uv run --frozen --package fast-back)

case "${1:-}" in
  prepare)
    # The register database must exist before prestart migrates it.
    "${run[@]}" python scripts/e2e_wis2.py create-database
    "${run[@]}" python scripts/seed_e2e_janitor.py create-database
    "${run[@]}" bash scripts/prestart.sh
    "${run[@]}" python -m src.bookings.seed
    # The gate scanner journey's event, ticket and pairing (#3073).
    "${run[@]}" python -m src.ticketing.e2e_seed
    # The employee and approver of the HR request journey (apps/web/gaa-admin/e2e).
    "${run[@]}" python scripts/seed_e2e_hr.py
    # The observer and reviewer of the record-only eRegister journey.
    "${run[@]}" python scripts/e2e_wis2.py seed-accounts
    # The CAP approval policy the warning desk needs (apps/web/gaa-admin/e2e).
    "${run[@]}" python scripts/seed_e2e_cap.py
    # The journey account as an owner of GAA, the ops entitlements and one log (tests/journeys/ops).
    "${run[@]}" python scripts/seed_e2e_ops.py
    # The journey account's real name (tests/journeys/account).
    "${run[@]}" python scripts/seed_e2e_account.py
    # The cleaner, contractor organisation and today's shift (tests/journeys/janitor).
    "${run[@]}" python scripts/seed_e2e_janitor.py
    # The passkey flags (local only) of the passkey journey (apps/web/auth/e2e).
    "${run[@]}" python scripts/seed_e2e_passkeys.py
    ;;
  reset-wis2)
    # Empties the register's observations and the send log (the eRegister journey).
    exec "${run[@]}" python scripts/e2e_wis2.py reset
    ;;
  drain-wis2)
    # Runs the WIS2 transfer once (the stack's worker does not); prints the count,
    # then the drop directory.
    exec "${run[@]}" python scripts/e2e_wis2.py drain
    ;;
  serve)
    # The API's worker runs beside it: booking emails go through the outbox and
    # only the worker sends them (to the mail catcher). It leaves out one job, the
    # WIS2 transfer, which the eRegister journey runs itself (`drain-wis2`; #4632).
    # E2E_WORKER=0, false or no leaves the worker out. Each process runs in its own
    # group (setsid) so the trap can stop uvicorn and the worker with everything
    # `uv run` started under them.
    pids=()
    stop_all() {
      trap - EXIT INT TERM
      local pid
      for pid in "${pids[@]}"; do
        kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
      done
    }
    trap stop_all EXIT
    trap 'stop_all; exit 143' INT TERM
    case "${E2E_WORKER:-1}" in
      0 | false | no | FALSE | NO) ;;
      *)
        setsid "${run[@]}" arq scripts.e2e_worker.WorkerSettings &
        pids+=("$!")
        ;;
    esac
    setsid "${run[@]}" uvicorn src.main:app --host 127.0.0.1 --port "${E2E_API_PORT:-8000}" &
    pids+=("$!")
    # Returns when uvicorn exits (the last started); the trap then stops the rest.
    wait "${pids[-1]}"
    ;;
  *)
    echo "usage: scripts/verification/e2e-api.sh prepare|serve|reset-wis2|drain-wis2" >&2
    exit 2
    ;;
esac
