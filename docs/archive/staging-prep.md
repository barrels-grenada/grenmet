# FastAPI → Staging/Production prep

> Archived 2026-12-11: historical staging prep checklist, done (do not follow its baseline-squash recipe); current source: [deployment.md](../deployment.md).

**Status:** Historical record  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-11-18

Status of the integrated GMS FastAPI backend hardening (auth / hr / cap) and the
remaining manual steps. Companion to `docs/fastapi-cap-audit.md`.

## Done (implemented + tested)

| Area | What | Notes |
|---|---|---|
| Permissions | Declarative catalog (`src/auth/permissions.py`) + default roles + idempotent seeder + governance guard test | Seeded in `scripts/initial_data.py` (prestart), not in test fixtures |
| Storage | `src/storage/` DO Spaces (S3-compatible) service: presigned upload/download, public URL, put/delete | Set `STORAGE_*` env to enable; `boto3` added |
| Worker | `src/worker/` arq + Redis; consumes `cap.job_event` outbox; **webhooks publisher** (HMAC) + **PDF publisher** (WeasyPrint → Spaces) | `redis`+`worker` compose services; MQTT/WIS2 = skipped (separate wis2box) |
| Rate limiting | slowapi now uses Redis store when `REDIS_URL` set (multi-instance safe) | in-memory fallback when unset |
| CAP drift | Reconciled FK `ondelete=CASCADE` + TEXT types on the **model** side; consolidated `alert.identifier` to a unique index | `alembic check` → "No new upgrade operations detected" |
| Auth | Redis-backed **account lockout** (fail-open) on both login endpoints | `LOGIN_*` settings; disabled when `REDIS_URL` unset |
| Auth | **2FA (TOTP)**: `/auth/users/me/security/2fa` (GET status; `/setup`, `/activate`, `/disable`); enforced at both login endpoints (`totp_code` in session body, `X-TOTP-Code` header for OAuth2) | `pyotp`; `User.totp_secret`/`totp_enabled` (migration `b2d4f6a8c1e3`) |
| Auth | **Token TTL cutover**: legacy bearer default 8 days → **60 min**; session access 15 min | ⚠ `.env.local` pins `ACCESS_TOKEN_EXPIRE_MINUTES=11520` — lower it for the new default to take effect |
| CAP publishers | **PDF** (WeasyPrint), **social image** + **static map** (Pillow, no tiles) → Spaces | MQTT/WIS2 still out of scope (separate wis2box) |
| Contract | `openapi.json` regenerated with 2FA routes | Run `pnpm generate:api-client` to sync the TS client |

## Required env vars for staging/prod (set in deploy env, not committed)

```text
ENVIRONMENT=staging|production
SECRET_KEY=<32+ chars, explicit>            # refusal-to-default enforced outside local
POSTGRES_PASSWORD / FIRST_SUPERUSER_PASSWORD  # strength-validated outside local
REDIS_URL=redis://<host>:6379/0             # enables worker, shared rate-limit, lockout
STORAGE_ENDPOINT_URL / STORAGE_BUCKET / STORAGE_ACCESS_KEY_ID / STORAGE_SECRET_ACCESS_KEY
STORAGE_PUBLIC_BASE_URL=<cdn base>          # optional
GAA_ADMIN_SSO_CLIENT_SECRET / CMS_SSO_CLIENT_SECRET  # single sign-on (ADR-0017), 32+ chars
```

## Remaining for you

1. **Lower `ACCESS_TOKEN_EXPIRE_MINUTES` in `.env.local` / staging / prod** — code default is
   now 60 min, but the env override (11520) wins until you change it. (Agents can't edit `.env`.)
2. **2FA frontend** — backend is done (enroll/activate/disable + login enforcement). The
   web apps need an enrollment UI (render `provisioning_uri` as a QR) and a `totp_code` field
   on the session-login form. Consider TOTP **recovery codes** as a follow-up.
3. **Encrypt `User.totp_secret` at rest** — stored plaintext for v1 (noted in `src/auth/totp.py`).
4. **`pnpm generate:api-client`** — regenerate the TS client from the updated `openapi.json`.
5. **Postgres collation mismatch** on `app` — `ALTER DATABASE app REFRESH COLLATION VERSION;`
   (cosmetic warning).
6. **MQTT/WIS2 publishers** — intentionally out of scope (separate wis2box deployment).

## Step 7 — fresh baseline squash

The old recipe here, which dropped the `hr`, `cap` and `public` schemas to rebuild the migration history, was removed because it destroys data in whatever database it is pointed at. Use the migration rules in `apps/api/fastapi/AGENTS.md`, and ask the owner before any destructive schema change.

## Operational lesson (worth keeping)

Run the test suite as **one process at a time** — the async fixtures truncate every table
per test, so concurrent `pytest` runs deadlock on table locks and leave
`idle-in-transaction` backends. Clear with:
`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='app' AND pid<>pg_backend_pid();`
