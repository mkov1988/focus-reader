#!/usr/bin/env bash
# The served text a narration run reads for one id.
#
#   text-url.sh <id>
#
# A book is /books/<id>.txt. A Key Ideas title (ids 800001 to 899999, the
# summaries pipeline's range: scripts/summaries/lib.mjs ID_BASE, and the
# app's isKeyIdeasId) is /summaries/<id>.txt, the same file the app reads,
# so the narrated words line up one to one with the words on screen.
set -euo pipefail
ID="${1:?id}"
ORIGIN="https://focus-reader-48z.pages.dev"
if [[ "$ID" =~ ^8[0-9]{5}$ ]] && (( ID >= 800001 )); then
  echo "$ORIGIN/summaries/$ID.txt"
else
  echo "$ORIGIN/books/$ID.txt"
fi
