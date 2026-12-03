#!/bin/bash
#   curl -fsSL https://raw.githubusercontent.com/GA-MO/baton/main/install.sh | bash

CLI_URL="${BATON_CLI_URL:-https://github.com/GA-MO/baton/releases/latest/download/baton-cli.tar.gz}"
NODE_DIST="${BATON_NODE_DIST:-https://nodejs.org/dist}"
CHROME_APP="${BATON_CHROME_APP:-/Applications/Google Chrome.app}"
APPS_DIR="${BATON_APPS_DIR:-/Applications}"
DIR="$HOME/.local/share/baton"
UPDATER_PUB="dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkgQTA0MzI3M0I3NTNENjAwQQpSV1FLWUQxMU95ZERvQzJGdkI1VXhaSlQwK0xJdWtCSjZ2NUcxeWRBSG4rRlhVL2hMeDJSTHE2Lwo="

read -r -d '' VERIFY <<'JS'
const { createHash, createPublicKey, verify } = require("node:crypto");
const fs = require("node:fs");
const [file, sigFile, version, pub] = process.argv.slice(1);
const lines = (text) => Buffer.from(text.trim(), "base64").toString("utf8").split("\n");
const refuse = (why) => (console.log(why), process.exit(1));
let sig;
try {
  sig = lines(fs.readFileSync(sigFile, "utf8"));
} catch {
  refuse("there is no signature file");
}
const pk = Buffer.from(lines(pub)[1] ?? "", "base64");
const bin = Buffer.from(sig[1] ?? "", "base64");
const global = Buffer.from(sig[3] ?? "", "base64");
if (pk.length !== 42 || bin.length !== 74 || global.length !== 64 || !sig[2]?.startsWith("trusted comment: ") || bin.subarray(0, 2).toString() !== "ED") refuse("the signature is not a minisign signature");
if (!bin.subarray(2, 10).equals(pk.subarray(2, 10))) refuse("it is signed with another key");
const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pk.subarray(10)]), format: "der", type: "spki" });
const signature = bin.subarray(10);
const trusted = sig[2].slice("trusted comment: ".length);
if (!verify(null, createHash("blake2b512").update(fs.readFileSync(file)).digest(), key, signature)) refuse("the signature does not match the file");
if (!verify(null, Buffer.concat([signature, Buffer.from(trusted)]), key, global)) refuse("the signature's trusted comment was changed");
const fields = trusted.split("\t");
if (!fields.includes("file:baton-cli.tar.gz") || !fields.includes(`version:${version}`)) refuse(`it is signed as ${trusted}, not baton-cli.tar.gz ${version}`);
JS
WORK="$HOME/Library/Caches/baton-install"

step=""

say() { printf '==> %s\n' "$*"; }

fail() {
  printf '\nbaton install: %s failed.\n%s\n' "$step" "$1" >&2
  exit 1
}

cleanup() {
  rm -rf "$WORK"
}
trap cleanup EXIT

json_value() {
  /usr/bin/plutil -extract "$1" raw -o - "$2" 2>/dev/null
}

main() {
case "$#:$1" in
  0: | 1:--cli) ;;
  *)
    printf 'baton install: unknown option "%s". Run it with no option.\n' "$*" >&2
    exit 2
    ;;
esac

step="Step 1 (check this Mac)"
say "Checking this Mac"
[ "$(uname -s)" = Darwin ] || fail "baton runs on macOS only."
[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] || fail "baton needs a Mac with Apple Silicon (M1 or later)."
[ -d "$CHROME_APP" ] || fail "Google Chrome is not in $(dirname "$CHROME_APP"). Install it from https://www.google.com/chrome/ and run this again."

step="Step 2 (download baton-cli.tar.gz)"
say "Downloading $CLI_URL"
rm -rf "$WORK" && mkdir -p "$WORK/unpack" "$WORK/node" || fail "Could not create $WORK. Remove it and run this again."
curl -fL --progress-bar -o "$WORK/baton-cli.tar.gz" "$CLI_URL" ||
  fail "Could not download $CLI_URL. Check your internet connection and run this again."
curl -fsSL -o "$WORK/baton-cli.tar.gz.sig" "$CLI_URL.sig" ||
  fail "Could not download $CLI_URL.sig, the signature that shows the download is Baton's. Check your internet connection and run this again."

step="Step 3 (unpack baton-cli.tar.gz)"
tar -xzf "$WORK/baton-cli.tar.gz" -C "$WORK/unpack" 2>/dev/null && [ -f "$WORK/unpack/baton/src/install-archive.js" ] ||
  fail "The download would not unpack; it may be incomplete. Run this again."
version="$(json_value version "$WORK/unpack/baton/package.json")"
node_version="$(json_value nodeRuntime.version "$WORK/unpack/baton/package.json")"
node_sha="$(json_value nodeRuntime.sha256 "$WORK/unpack/baton/package.json")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$node_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$node_sha" =~ ^[0-9a-f]{64}$ ]] ||
  fail "The downloaded baton does not say its version and the Node.js it runs on. Run this again."

step="Step 4 (download Node.js $node_version)"
node_archive="node-v$node_version-darwin-arm64.tar.gz"
NODE="$DIR/node/$node_version/bin/node"
if [ -x "$NODE" ]; then
  say "Node.js $node_version is already in $DIR"
else
  say "Downloading Node.js $node_version from $NODE_DIST"
  curl -fL --progress-bar -o "$WORK/$node_archive" "$NODE_DIST/v$node_version/$node_archive" &&
    curl -fsSL -o "$WORK/SHASUMS256.txt" "$NODE_DIST/v$node_version/SHASUMS256.txt" ||
    fail "Could not download Node.js $node_version from $NODE_DIST. Check your internet connection and run this again."
  actual="$(shasum -a 256 "$WORK/$node_archive" | cut -d ' ' -f 1)"
  listed="$(grep "  $node_archive\$" "$WORK/SHASUMS256.txt" | cut -d ' ' -f 1)"
  [ "$actual" = "$node_sha" ] && [ "$actual" = "$listed" ] ||
    fail "The Node.js download does not match its SHA-256 (baton pins $node_sha, nodejs.org lists ${listed:-nothing}, the file is $actual). Nothing was installed. Run this again."
  tar -xzf "$WORK/$node_archive" -C "$WORK/node" --strip-components 1 "${node_archive%.tar.gz}/bin/node" 2>/dev/null &&
    NODE="$WORK/node/bin/node" && "$NODE" --version >/dev/null ||
    fail "The Node.js download would not unpack or run. Run this again."
fi

step="Step 5 (check the signature of baton-cli.tar.gz)"
why="$("$NODE" -e "$VERIFY" "$WORK/baton-cli.tar.gz" "$WORK/baton-cli.tar.gz.sig" "$version" "$UPDATER_PUB")" ||
  fail "baton-cli.tar.gz isn't signed with Baton's release key, so it may be damaged or not from Baton (${why:-the check did not run}). Nothing was installed."

step="Step 6 (copy baton to $DIR)"
result="$("$NODE" "$WORK/unpack/baton/src/install-archive.js" "$DIR" "$WORK/baton-cli.tar.gz" "$WORK/$node_archive" "$WORK/SHASUMS256.txt")" ||
  fail "Could not install baton in $DIR. Its message is above."
case "$result" in
  installed) say "Installed baton $version in $DIR" ;;
  *) say "baton $version is already in $DIR" ;;
esac
rm -rf "$WORK"

step="Step 7 (set up and check baton)"
echo
echo "baton $version is installed in $DIR."
if [ ! -f "$DIR/updates.json" ] || grep -q '"automatic":true' "$DIR/updates.json"; then
  echo "baton checks GitHub for a newer version once a day when you use it; run baton update to install it."
else
  echo "Automatic update checks are off; run baton update to look for a newer version."
fi
if [ -d "$APPS_DIR/Baton.app" ]; then
  echo "Baton.app in $APPS_DIR is no longer updated, and your agents now use this baton. Quit Baton and move Baton.app to the Trash when you like."
  echo "If Claude Desktop has the Baton extension, install Baton.mcpb again from https://github.com/GA-MO/baton/releases/latest so it starts this baton."
fi
say "baton doctor --fix"
"$DIR/current/node" "$DIR/current/bin/baton.js" doctor --fix
case $? in
  0) ;;
  1) echo "baton is installed; run baton doctor again once you have done what it says above." ;;
  *) fail "baton doctor did not run. Its output is above." ;;
esac
}

main "$@" </dev/null
