#!/usr/bin/env bash
# Install the repo's heavy wrapper to ~/.local/bin/heavy, or check for drift.
#   scripts/agents/install-heavy.sh          copy scripts/agents/heavy over the installed one
#   scripts/agents/install-heavy.sh --check  warn (exit 1) when the installed copy differs
# Run it on each laptop after merging a change to scripts/agents/heavy.
# Installing replaces the file atomically (rename), so a running wrapper keeps its old copy.
set -eu
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
src="$here/heavy"
dest=${HEAVY_INSTALL_PATH:-$HOME/.local/bin/heavy}

if [ "${1:-}" = "--check" ]; then
  if cmp -s "$src" "$dest"; then
    echo "heavy: $dest matches the repo copy"
    exit 0
  fi
  echo "heavy: WARNING: $dest differs from scripts/agents/heavy; run scripts/agents/install-heavy.sh" >&2
  exit 1
fi

mkdir -p "$(dirname "$dest")"
tmp=$(mktemp "$dest.XXXXXX")
cp "$src" "$tmp"
chmod 755 "$tmp"
mv -f "$tmp" "$dest"
echo "heavy: installed $dest"
