#!/usr/bin/env bash
# Build build/Baton.dmg: the app plus an /Applications shortcut, laid out
# for drag-to-install. Uses only hdiutil and, best-effort, Finder through
# AppleScript for the icon layout.
set -euo pipefail

cd "$(dirname "$0")/.."

APP_NAME="Baton"
VOL_NAME="Baton"
APP_DIR="build/${APP_NAME}.app"
DMG_OUT="build/Baton.dmg"
STAGE="build/dmg-staging"
TMP_DMG="build/dmg-tmp.dmg"

bash scripts/build-app.sh
bash scripts/make-claude-packages.sh

rm -rf "$STAGE" "$DMG_OUT" "$TMP_DMG"
mkdir -p "$STAGE"
cp -R "$APP_DIR" "$STAGE/"
ln -s /Applications "$STAGE/Applications"

SIZE_MB=$(( $(du -sm "$STAGE" | cut -f1) + 60 ))
echo "▸ Creating ${SIZE_MB}MB writable image…"
hdiutil create -volname "$VOL_NAME" -srcfolder "$STAGE" -fs HFS+ \
    -format UDRW -size "${SIZE_MB}m" -ov "$TMP_DMG" >/dev/null

DEVICE=$(hdiutil attach -readwrite -noverify -noautoopen "$TMP_DMG" \
    | grep -E '^/dev/' | head -1 | awk '{print $1}')
MOUNT="/Volumes/$VOL_NAME"
echo "▸ Mounted at $MOUNT ($DEVICE)"

echo "▸ Arranging window layout…"
osascript <<EOT 2>/dev/null || echo "  (skipped layout: Finder automation unavailable)"
tell application "Finder"
    tell disk "$VOL_NAME"
        open
        set current view of container window to icon view
        set toolbar visible of container window to false
        set statusbar visible of container window to false
        set the bounds of container window to {200, 120, 720, 480}
        set vo to the icon view options of container window
        set arrangement of vo to not arranged
        set icon size of vo to 112
        set position of item "${APP_NAME}.app" of container window to {140, 170}
        set position of item "Applications" of container window to {380, 170}
        update without registering applications
        delay 1
        close
    end tell
end tell
EOT

sync
hdiutil detach "$DEVICE" >/dev/null || hdiutil detach "$DEVICE" -force >/dev/null

echo "▸ Compressing…"
hdiutil convert "$TMP_DMG" -format UDZO -imagekey zlib-level=9 -o "$DMG_OUT" -ov >/dev/null
rm -f "$TMP_DMG"
rm -rf "$STAGE"

echo "✓ Created $DMG_OUT ($(du -h "$DMG_OUT" | cut -f1))"
echo "  Not notarized: recipients open Baton with right-click → Open the first"
echo "  time, or run: xattr -dr com.apple.quarantine /Applications/Baton.app"
