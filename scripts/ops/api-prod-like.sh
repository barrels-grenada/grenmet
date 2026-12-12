#!/usr/bin/env bash
# Run the local API stack the way production runs it (#2971): the built image,
# no source bind mounts, no --reload, the same prestart migrations and workers.
#
#   scripts/ops/api-prod-like.sh up      build, start and wait for /utils/ready/
#   scripts/ops/api-prod-like.sh config  print the merged compose (no Docker start)
#   scripts/ops/api-prod-like.sh down    stop the API services (infra stays up)
#
# HOST ONLY, like `pnpm start`. Go back to live reload with `pnpm start`.
# Details: docs/api/development.md ("Production parity").
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
API="$ROOT/apps/api/fastapi"
ENV_FILE="${PROD_LIKE_ENV_FILE:-$API/.env.local}"
INFRA_ENV_FILE="${PROD_LIKE_INFRA_ENV_FILE:-$ROOT/infra/docker/.env.local}"

api_compose() {
  docker compose -p grenmet-api --env-file "$ENV_FILE" \
    -f "$API/docker-compose.yml" -f "$API/docker-compose.prod-like.yml" "$@"
}

case "${1:-up}" in
  up)
    docker compose -p grenmet --env-file "$INFRA_ENV_FILE" \
      -f "$ROOT/infra/docker/docker-compose.yml" --profile tools up -d
    # --force-recreate drops containers that still hold the bind mounts of `pnpm start`.
    api_compose up --build -d --force-recreate --wait
    for _ in $(seq 1 30); do
      if curl -fsS http://localhost:8000/api/v1/utils/ready/; then
        echo
        exit 0
      fi
      sleep 2
    done
    echo "API did not report ready at http://localhost:8000/api/v1/utils/ready/" >&2
    exit 1
    ;;
  config)
    shift
    api_compose config "$@"
    ;;
  down)
    api_compose down
    ;;
  *)
    echo "usage: $0 up|config|down" >&2
    exit 2
    ;;
esac
