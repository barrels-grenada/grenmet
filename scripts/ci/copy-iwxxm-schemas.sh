#!/usr/bin/env bash
# Copies the pinned IWXXM schemas from one shallow clone of their Git tag, so the
# API jobs need one request instead of 100 raw.githubusercontent.com downloads,
# which often answer HTTP 503. (The release archive leaves out externalSchema.)
# Never fails the job: scripts/fetch_iwxxm_schemas.py runs next, checks every file
# against its SHA-256 and downloads the set when this copy is missing or not exact.
set -uo pipefail

api="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../apps/api/fastapi" && pwd)"
manifest="${IWXXM_MANIFEST:-$api/src/iwxxm/iwxxm_schema_manifest.json}"
destination="${IWXXM_DESTINATION:-$api/src/iwxxm/iwxxm_xsd/2025-2}"

give_up() {
  echo "::warning::could not copy the IWXXM schemas from their Git tag; downloading them one by one"
  exit 0
}

# Next to the destination, so the last step is a rename. Without this directory the
# paths below would start at the root, so stop here.
mkdir -p "$(dirname "$destination")" || give_up
work="$(mktemp -d "$(dirname "$destination")/.copy-XXXXXX")" && [ -n "$work" ] || give_up
trap 'rm -rf "$work"' EXIT

copy() {
  local source tag
  source="$(jq -er .source "$manifest")" && tag="$(jq -er .tag "$manifest")" || return 1
  rm -rf "${work:?}/clone" "${work:?}/files"
  GIT_TERMINAL_PROMPT=0 timeout 60 git -c advice.detachedHead=false \
    clone --quiet --depth 1 --branch "$tag" -- "$source" "$work/clone" || return 1
  mkdir -p "$work/files" || return 1
  # Only the files that the manifest names.
  jq -r '.files | keys[]' "$manifest" |
    (cd "$work/clone" && xargs -d '\n' cp --parents -t "$work/files" --) || return 1
  # Keep the old files until the new ones are in place.
  if [ -e "$destination" ]; then
    rm -rf "${work:?}/old" && mv -T "$destination" "$work/old" || return 1
  fi
  mv -T "$work/files" "$destination" && return 0
  [ ! -e "$work/old" ] || mv -T "$work/old" "$destination"
  return 1
}

for attempt in 1 2 3; do
  if copy; then
    echo "copied the IWXXM schemas from their Git tag"
    exit 0
  fi
  [ "$attempt" = 3 ] || sleep "${IWXXM_RETRY_SECONDS:-5}"
done
give_up
