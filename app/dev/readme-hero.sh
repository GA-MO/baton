#!/usr/bin/env bash
# The terminal needs Screen Recording permission.
set -euo pipefail
cd "$(dirname "$0")/../.."
APP="app/build/Baton.app/Contents/MacOS/baton"
OUT="docs/baton.png"
[ -x "$APP" ] || { echo "No $APP. Run app/scripts/build-app.sh first." >&2; exit 1; }

WORK="$(mktemp -d)"
PID=""
cleanup() {
    if [ -n "$PID" ]; then
        kill "$PID" 2>/dev/null || true
        wait "$PID" 2>/dev/null || true
    fi
    rm -rf "$WORK"
}
trap cleanup EXIT

node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs";
const [src, dst] = process.argv.slice(1);
const state = JSON.parse(readFileSync(src, "utf8"));
const now = Date.now();
state.createdAt = now;
state.imported.at = new Date(now - 86_400_000).toISOString();
for (const s of state.spaces) {
  s.startedAt = new Date(now - s.startedAgo * 1000).toISOString();
  delete s.startedAgo;
}
writeFileSync(dst, JSON.stringify(state));
' app/dev/readme-hero.json "$WORK/state.json"

BATON_CLI="$PWD/app/dev/fake-baton.js" BATON_FAKE_STATE="$WORK/state.json" BATON_FAKE_STEP_MS=86400000 \
    BATON_HOME="$WORK/home" BATON_DEV_OPEN_WINDOW=space=21 "$APP" >/dev/null 2>&1 &
PID=$!

window_id() {
    swift - "$PID" <<'SWIFT' 2>/dev/null
import CoreGraphics
let pid = Int32(CommandLine.arguments[1])!
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
let main = windows.first { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }
if let id = main?[kCGWindowNumber as String] { print(id) }
SWIFT
}

ID=""
for _ in $(seq 1 30); do
    ID="$(window_id)"
    [ -n "$ID" ] && break
    sleep 0.5
done
[ -n "$ID" ] || { echo "Baton's window did not open." >&2; exit 1; }
sleep 4
screencapture -o -x -l "$ID" "$OUT"
echo "✓ Wrote $OUT ($(sips -g pixelWidth -g pixelHeight "$OUT" | awk '/pixel/ {printf "%s ", $2}')px)"
