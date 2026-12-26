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
  echo "::warning::could not copy the IWXXM schemas from their Git tag; the next step downloads them one by one"
  exit 0
}

# Files that are already there are never replaced: the fetch step judges them.
if [ -e "$destination" ]; then
  echo "IWXXM schemas are already there; nothing copied"
  exit 0
fi

source="$(jq -er .source "$manifest")" || give_up
tag="$(jq -er .tag "$manifest")" || give_up
commit="$(jq -er .tag_commit "$manifest")" || give_up
# Every name must stay inside the clone and the copy, and take one line below.
jq -e '.files | keys | length > 0 and all((test("[[:cntrl:]]") | not) and (split("/") | all(. != "" and . != "." and . != "..")))' \
  "$manifest" >/dev/null || give_up

# Next to the destination, so the last step is one rename.
mkdir -p "$(dirname "$destination")" || give_up
work="$(mktemp -d "$(dirname "$destination")/.copy-XXXXXX")" && [ -n "$work" ] || give_up
trap 'rm -rf "$work"' EXIT

copy() {
  local try="$work/$1"
  mkdir -p "$try/files" || return 1
  GIT_TERMINAL_PROMPT=0 timeout 60 git -c advice.detachedHead=false -c core.symlinks=false \
    clone --quiet --depth 1 --branch "$tag" -- "$source" "$try/clone" || return 1
  [ "$(git -C "$try/clone" rev-parse HEAD)" = "$commit" ] || return 1
  # Only the files that the manifest names.
  jq -r '.files | keys[]' "$manifest" |
    (cd "$try/clone" && xargs -d '\n' cp --parents -t "$try/files" --) || return 1
  mv -T "$try/files" "$destination"
}

for attempt in 1 2 3; do
  if copy "$attempt"; then
    echo "copied the IWXXM schemas from their Git tag"
    exit 0
  fi
  [ "$attempt" = 3 ] || sleep "${IWXXM_RETRY_SECONDS:-5}"
done
give_up
