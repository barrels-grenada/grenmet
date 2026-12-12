# API Deployment

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

How to build and run the production FastAPI image (`apps/api/fastapi`) on your own
machine. Staging and production do not use these steps: CI builds the image once on
`dev` and promotes it by digest through `infra/docker/docker-compose.deploy.yml`
(see [deployment](../deployment.md#pipeline-overview) and the
[release runbook](../operations/release-runbook.md)).

## Prerequisites

- Docker and Docker Compose
- Configured environment file (`apps/api/fastapi/.env.local`)
- Reachable PostgreSQL instance

Create the local env file if needed:

```bash
cp apps/api/fastapi/.env.local.example apps/api/fastapi/.env.local
```

## Build Production Image

```bash
docker build -f apps/api/fastapi/Dockerfile.prod -t grenmet-api:prod .
```

## Run Database Migrations

If you are deploying into the local shared Docker network (`grenmet`):

```bash
docker run --rm \
	--network grenmet \
	--env-file apps/api/fastapi/.env.local \
	-e POSTGRES_SERVER=grenmet-postgres \
	grenmet-api:prod \
	alembic upgrade head
```

## Start API Container

```bash
docker run --rm \
	--name grenmet-api \
	--network grenmet \
	--env-file apps/api/fastapi/.env.local \
	-e POSTGRES_SERVER=grenmet-postgres \
	-e SMTP_HOST=grenmet-mailcatcher \
	-e SMTP_PORT=1025 \
	-e SMTP_TLS=false \
	-p 8000:8000 \
	grenmet-api:prod
```

## Smoke Checks

```bash
curl http://localhost:8000/api/v1/utils/health-check/
curl http://localhost:8000/api/v1/openapi.json
```

In `local` and `staging` environments, docs are exposed at:

- `http://localhost:8000/swagger`
- `http://localhost:8000/redoc`
- `http://localhost:8000/scalar`

## Rollback

Locally, start the previous image tag with the same env and network settings.
Staging and production roll back by redeploying an earlier release's digests; see
[Rollback / redeploy](../operations/release-runbook.md#rollback--redeploy).

## Notes

- Shared infra compose files are in `infra/docker/`.
- CI validation for API, quality checks, and OpenAPI export runs in `.github/workflows/ci-api.yml`.
