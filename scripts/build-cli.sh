#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
STAGE="build/baton"

echo "▸ Staging baton with production dependencies…"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R bin src skill package.json package-lock.json updater.pub "$STAGE/"
(
    cd "$STAGE"
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --omit=dev --ignore-scripts --no-bin-links --no-audit --no-fund --loglevel=error
)
rm -f "$STAGE/package-lock.json"

scripts/make-claude-packages.sh
