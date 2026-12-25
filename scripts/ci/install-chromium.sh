#!/usr/bin/env bash
# Install Playwright's Chromium and its system libraries with a time limit and a
# retry of their own, so a stalled download or apt mirror can never use up a
# job's whole limit. A browser restored from the cache makes the first phase a
# no-op. Run from the repository root after the workspace install.
set -euo pipefail

playwright=${PLAYWRIGHT_BIN:-$PWD/node_modules/.bin/playwright}
limit=${CHROMIUM_ATTEMPT_SECONDS:-110}
attempts=2
# timeout reads 0 as no limit at all.
if ! [[ $limit =~ ^[1-9][0-9]*$ ]]; then
  echo "::error::CHROMIUM_ATTEMPT_SECONDS must be a whole number of seconds above 0, got '$limit'."
  exit 1
fi
# Worst case: both phases use both attempts, 4 x (limit + 10s to kill) plus 70s of
# package repair and up to 9s of probes. That must end before the step timeout, or the
# step is cut off without the message below (shared-caches.test.mjs checks it).

# install-deps runs apt as root. timeout has to be root too: an unprivileged one
# cannot stop apt-get, which would keep the package lock and fail the retry.
root=()
if [ "$(id -u)" -ne 0 ]; then root=(sudo env "PATH=$PATH"); fi

repair_browser() {
  # A killed download leaves its lock behind.
  rm -rf "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}/__dirlock"
}

repair_packages() {
  # A killed apt run can leave packages half configured.
  "${root[@]}" timeout --kill-after=10s 60s dpkg --configure -a || true
}

bounded() {
  local what=$1 repair=$2 attempt status
  shift 2
  for attempt in $(seq 1 "$attempts"); do
    status=0
    "$@" || status=$?
    if [ "$status" -eq 0 ]; then return 0; fi
    # timeout exits 124, or 137 when it had to kill.
    echo "::warning::$what: attempt $attempt of $attempts failed (exit $status; 124 or 137 means it passed ${limit}s)"
    if [ "$attempt" -lt "$attempts" ]; then "$repair"; fi
  done
  echo "::error::$what: gave up after $attempts attempts of at most ${limit}s each. No browser check ran; re-run the job, and if it fails again check the Playwright CDN and the runner's apt mirrors."
  return 1
}

dependencies_ready() {
  local cache=${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}
  local binary libraries fonts
  # Playwright launches the separate shell by default in headless jobs.
  # Don't guess which build is current if the cache contains several.
  local browsers=("$cache"/chromium-*/chrome-linux64/chrome)
  local shells=("$cache"/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell)
  if (( ${#browsers[@]} != 1 || ${#shells[@]} != 1 )); then
    echo "Chromium binary selection ambiguous; running install-deps."
    return 1
  fi
  for binary in "${browsers[@]}" "${shells[@]}"; do
    if [[ ! -f $binary || ! -x $binary ]]; then
      echo "Chromium binary missing or not executable; running install-deps."
      return 1
    fi
    if ! libraries=$(LC_ALL=C timeout -s KILL 3s ldd "$binary") || [[ $libraries != *"=>"* ]]; then
      echo "Chromium ldd failed or inconclusive for ${binary##*/}; running install-deps."
      return 1
    fi
    if [[ $libraries == *"not found"* ]]; then
      echo "Chromium library not found for ${binary##*/}; running install-deps."
      return 1
    fi
  done
  # UI smoke saves text screenshots. Check Playwright's Arial-compatible
  # fallback by family, since fc-match can silently substitute another font.
  if ! fonts=$(timeout -s KILL 3s fc-list 'Liberation Sans:lang=en' family) || [[ -z $fonts ]]; then
    echo "Chromium text font unavailable or unverified; running install-deps."
    return 1
  fi
  echo "Chromium libraries and text font available; skipping install-deps."
}

bounded "Chromium download" repair_browser \
  timeout --kill-after=10s "${limit}s" "$playwright" install chromium
if dependencies_ready; then exit 0; fi
bounded "Chromium system libraries" repair_packages \
  "${root[@]}" timeout --kill-after=10s "${limit}s" "$playwright" install-deps chromium
