#!/usr/bin/env bash
# Regenerates the README cards and the social preview with cardshot
# (https://github.com/whosdrix/cardshot). Start it first:
#
#   docker run -p 3000:3000 ghcr.io/whosdrix/cardshot
#   scripts/cards.sh
#
# The numbers come from corpus/RESULTS.md. Update them here after
# `npm run precision` changes that file.
set -euo pipefail

CARDSHOT="${CARDSHOT_URL:-http://localhost:3000}"
OUT="$(cd "$(dirname "$0")/.." && pwd)/.github/assets"
mkdir -p "$OUT"

card() {
  local file="$1"
  shift
  local args=()
  for pair in "$@"; do args+=(--data-urlencode "$pair"); done
  curl -fsS -G "$CARDSHOT/og" "${args[@]}" -o "$OUT/$file"
  echo "$file"
}

# The mark: a check with its long stroke faded, a pass that is only half there.
LOGO_SVG='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 44"><rect width="44" height="44" rx="10" fill="#ff6257"/><path d="M19 30 33 13" fill="none" stroke="#09090b" stroke-width="5" stroke-linecap="round" opacity=".4"/><path d="M11 22 19 30" fill="none" stroke="#09090b" stroke-width="5" stroke-linecap="round"/></svg>'
LOGO="data:image/svg+xml;base64,$(printf '%s' "$LOGO_SVG" | base64 | tr -d '\n')"

feature() {
  card "$1.png" template=basic site=nofudge "logo=$LOGO" accent=ff6257 "title=$2" "subtitle=$3"
}

feature skip "Skipped, deleted, loosened." \
  "it.skip, deleted asserts, toBe swapped for toBeGreaterThan, rewritten expected values. JS/TS, Python, Go and Rust."

feature prove "Then it proves it." \
  "Reruns the original test against the new code. If that fails, the change was hiding a bug."

feature hook "Stops the agent, not you." \
  "A Claude Code Stop hook hands the findings back to the agent before it can say “done”."

feature corpus "58 of 58 fudges caught." \
  "0 of 23 honest changes flagged as fudges. 81 runnable test cases."

card social-preview.png template=basic w=1280 h=640 accent=ff6257 \
  title=nofudge \
  "subtitle=Your agent says the tests pass. Check how." \
  site=github.com/whosdrix/nofudge
