#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
PROFILE="$(mktemp -d)"
trap 'rm -rf "$PROFILE"' EXIT
for page in backoffice otp billing; do
    "$CHROME" --headless --disable-gpu --hide-scrollbars --user-data-dir="$PROFILE" \
        --window-size=960,600 --screenshot="$PROFILE/$page.png" "file://$PWD/$page.html" 2>/dev/null
    sips -s format jpeg -s formatOptions 72 "$PROFILE/$page.png" --out "$page.jpg" >/dev/null
done
ls -l backoffice.jpg otp.jpg billing.jpg
