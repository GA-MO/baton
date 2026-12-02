#!/bin/bash
# Installs Baton.app and sets it up for the coding agents on this Mac:
#   curl -fsSL https://raw.githubusercontent.com/GA-MO/baton/main/install.sh | bash
# Running it again changes nothing once Baton is current. It never imports sign-ins or reads a Chrome profile.
#
# Test hooks: BATON_APPS_DIR installs somewhere other than /Applications, BATON_DMG_URL takes another
# download (file:// for a local DMG), BATON_CHROME_APP checks for Chrome at another path, and
# BATON_NO_OPEN=1 skips opening the app.

APPS_DIR="${BATON_APPS_DIR:-/Applications}"
DMG_URL="${BATON_DMG_URL:-https://github.com/GA-MO/baton/releases/latest/download/Baton.dmg}"
CHROME_APP="${BATON_CHROME_APP:-/Applications/Google Chrome.app}"
APP="$APPS_DIR/Baton.app"
EXE="$APP/Contents/MacOS/baton"
WORK="$HOME/Library/Caches/baton-install"
MOUNT="$WORK/mnt"
MANUAL="https://github.com/GA-MO/baton#install-by-hand"
QUIT_SECONDS=10

step=""
quit_by_us=0
mounted=0

say() { printf '==> %s\n' "$*"; }

fail() {
  printf '\nbaton install: %s failed.\n%s\n' "$step" "$1" >&2
  exit 1
}

cleanup() {
  [ "$mounted" = 1 ] && hdiutil detach -quiet "$MOUNT" >/dev/null 2>&1
  rm -rf "$WORK"
  if [ "$quit_by_us" = 1 ] && [ -d "$APP" ] && [ -z "$BATON_NO_OPEN" ] && [ -z "$(running_pids)" ]; then
    open "$APP" >/dev/null 2>&1
  fi
}
trap cleanup EXIT

running_pids() {
  ps -axo pid=,uid=,comm= | awk -v uid="$(id -u)" -v exe="$EXE" '$2 == uid && substr($0, index($0, $3)) == exe { print $1 }'
}

bundle_version() {
  /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$1/Contents/Info.plist" 2>/dev/null
}

main() {
step="Step 1 (check this Mac)"
say "Checking this Mac"
case "$APPS_DIR" in /*) ;; *) fail "BATON_APPS_DIR must be an absolute path, not $APPS_DIR." ;; esac
[ "$(uname -s)" = Darwin ] || fail "Baton runs on macOS only."
[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] || fail "Baton needs a Mac with Apple Silicon (M1 or later)."
[ -d "$CHROME_APP" ] || fail "Google Chrome is not in $(dirname "$CHROME_APP"). Install it from https://www.google.com/chrome/ and run this again."

step="Step 2 (download Baton.dmg)"
say "Downloading $DMG_URL"
[ -d "$MOUNT" ] && hdiutil detach -quiet "$MOUNT" >/dev/null 2>&1
rm -rf "$WORK" && mkdir -p "$WORK" || fail "Could not create $WORK. Remove it and run this again."
curl -fL --progress-bar -o "$WORK/Baton.dmg" "$DMG_URL" ||
  fail "Could not download $DMG_URL. Check your internet connection and run this again, or download Baton.dmg in a browser and follow $MANUAL"

step="Step 3 (open the disk image)"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$MOUNT" "$WORK/Baton.dmg" >/dev/null 2>&1 ||
  fail "The downloaded disk image would not open; the download may be incomplete. Run this again."
mounted=1
[ -d "$MOUNT/Baton.app" ] || fail "The disk image has no Baton.app. Run this again, or follow $MANUAL"
new_version="$(bundle_version "$MOUNT/Baton.app")"
old_version="$(bundle_version "$APP")"

if [ -n "$old_version" ] && [ "$old_version" = "$new_version" ]; then
  say "Baton $new_version is already in $APPS_DIR"
else
  step="Step 4 (quit Baton)"
  if [ -n "$(running_pids)" ]; then
    say "Quitting Baton"
    quit_by_us=1
    kill $(running_pids) 2>/dev/null
    i=0
    while [ -n "$(running_pids)" ] && [ "$i" -lt "$QUIT_SECONDS" ]; do sleep 1; i=$((i + 1)); done
    [ -z "$(running_pids)" ] || fail "Baton is still running after $QUIT_SECONDS seconds. Choose Quit Baton from its menu bar icon, then run this again."
  fi

  step="Step 5 (copy Baton to $APPS_DIR)"
  say "Installing Baton ${new_version:-?} in $APPS_DIR"
  rm -rf "$APP.new" &&
    ditto "$MOUNT/Baton.app" "$APP.new" &&
    rm -rf "$APP" &&
    mv "$APP.new" "$APP" ||
    fail "Could not write to $APPS_DIR. Check that your account can install apps (an admin account can), then run this again."

fi

step="Step 6 (clear the quarantine flag)"
xattr -dr com.apple.quarantine "$APP" ||
  fail "Could not clear the quarantine flag. Run: xattr -dr com.apple.quarantine \"$APP\""

step="Step 7 (eject the disk image)"
hdiutil detach -quiet "$MOUNT" >/dev/null 2>&1 || fail "Could not eject $MOUNT. Eject it in Finder and run this again."
mounted=0
rm -rf "$WORK"

step="Step 8 (open Baton)"
if [ -z "$BATON_NO_OPEN" ] && [ -z "$(running_pids)" ]; then
  say "Opening Baton"
  open "$APP" || fail "Could not open $APP. Open it from $APPS_DIR yourself, then run this again."
fi
quit_by_us=0

NODE="$APP/Contents/Resources/node"
CLI="$APP/Contents/Resources/baton/bin/baton.js"

step="Step 9 (set up your coding agents)"
agents_json="$("$NODE" "$CLI" agents --json)" || fail "baton agents did not run. Output: $agents_json"
found="$(printf '%s' "$agents_json" | "$NODE" -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => console.log(JSON.parse(s).filter((a) => a.kind === "skill" && a.detected).map((a) => a.id).join(",")))')" ||
  fail "Could not read the agent list: $agents_json"
say "Setting up ${found:-no coding agents} and the baton command"
"$NODE" "$CLI" setup --agents "$found" --cli || fail "baton setup did not finish. Its output is above."

step="Step 10 (add ~/.local/bin to your PATH)"
login_path="$(env -i HOME="$HOME" USER="$USER" /bin/zsh -lic 'print -r -- "$PATH"' </dev/null 2>/dev/null)"
case ":$login_path:" in
  *":$HOME/.local/bin:"*) say "~/.local/bin is already on your PATH" ;;
  *)
    printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >>"$HOME/.zprofile" || fail "Could not write ~/.zprofile. Add this line to it yourself: export PATH=\"\$HOME/.local/bin:\$PATH\""
    say "Added ~/.local/bin to your PATH in ~/.zprofile. Open a new terminal, and restart your agent, to use baton."
    ;;
esac

step="Step 11 (check the install)"
BATON="$HOME/.local/bin/baton"
say "baton agents"
"$BATON" agents || fail "baton agents failed. Its output is above."
say "baton status"
"$BATON" status || fail "baton status failed. Its output is above."

echo
if "$BATON" status --json | grep -q '"imported":null'; then
  cat <<'EOF'
Baton is installed. Three steps are left for you in Baton's onboarding window:
  1. Chrome profile: choose the profile to copy sign-ins from.
  2. Sites: choose which sites an agent may use.
  3. Import: Baton copies those sites' sign-ins into its own profile.
They decide which of your accounts an agent can reach, so Baton leaves them to you.
In the last step, Agents, your coding agents are already set up. Keep Claude Desktop
checked to connect it through its config file (the recommended way), or uncheck it
if you don't use it or will install its extension instead.
EOF
else
  echo "Baton is installed and already has your sign-ins. Nothing is left for you to do."
fi
}

main "$@" </dev/null
