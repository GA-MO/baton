#!/usr/bin/env bash
# Build build/Baton.app: the Tauri shell, a pinned Node.js runtime and the
# baton CLI with its one dependency, signed by sign-app.sh. Apple Silicon only.
set -euo pipefail

cd "$(dirname "$0")/.."
APP_ROOT="$PWD"
REPO_ROOT="$(cd .. && pwd)"

APP_NAME="Baton"
BUNDLE_ID="com.sbpdigital.baton"
EXECUTABLE="baton"
VERSION="0.2.0"
CLI="baton"
APP_DIR="build/${APP_NAME}.app"

NODE_VERSION="22.23.2"
NODE_SHA256="61130f394c1630d211dd50aecc4353d379480f36d3ac913cd85dbba1aed585c6"
NODE_DIST="node-v${NODE_VERSION}-darwin-arm64"
CACHE=".cache"
NODE_TARBALL="$CACHE/${NODE_DIST}.tar.gz"
NODE_DIR="$CACHE/${NODE_DIST}"

[ "$(uname -m)" = "arm64" ] || { echo "Baton builds on Apple Silicon only." >&2; exit 1; }
mkdir -p "$CACHE"

echo "▸ Node.js ${NODE_VERSION} runtime…"
if [ ! -f "$NODE_TARBALL" ]; then
    curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/${NODE_DIST}.tar.gz" -o "$NODE_TARBALL.part"
    mv "$NODE_TARBALL.part" "$NODE_TARBALL"
fi
echo "${NODE_SHA256}  ${NODE_TARBALL}" | shasum -a 256 -c - >/dev/null || {
    echo "SHA-256 mismatch for $NODE_TARBALL; deleting it." >&2
    rm -f "$NODE_TARBALL"
    exit 1
}
if [ ! -x "$NODE_DIR/bin/node" ]; then
    rm -rf "$NODE_DIR"
    tar -xzf "$NODE_TARBALL" -C "$CACHE"
fi

echo "▸ Staging ${CLI} with production dependencies…"
STAGE="$CACHE/stage/$CLI"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R "$REPO_ROOT/bin" "$REPO_ROOT/src" "$REPO_ROOT/skill" "$REPO_ROOT/package.json" "$REPO_ROOT/package-lock.json" "$STAGE/"
(
    cd "$STAGE"
    PATH="$APP_ROOT/$NODE_DIR/bin:$PATH" PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
        npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error
)
rm -f "$STAGE/package-lock.json"

echo "▸ Building the Tauri shell…"
"${CARGO:-$HOME/.cargo/bin/cargo}" build --release --manifest-path src-tauri/Cargo.toml

echo "▸ Assembling ${APP_DIR}…"
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
cp "src-tauri/target/release/$EXECUTABLE" "$APP_DIR/Contents/MacOS/$EXECUTABLE"
cp "$NODE_DIR/bin/node" "$APP_DIR/Contents/Resources/node"
cp -R "$STAGE" "$APP_DIR/Contents/Resources/$CLI"
cp src-tauri/icons/AppIcon.icns "$APP_DIR/Contents/Resources/AppIcon.icns"
mkdir -p "$APP_DIR/Contents/Resources/licenses"
cp ui/fonts/*-OFL.txt "$APP_DIR/Contents/Resources/licenses/"
cp "$NODE_DIR/LICENSE" "$APP_DIR/Contents/Resources/licenses/Node.js-LICENSE.txt"
sed -e "s/__APP_NAME__/$APP_NAME/g" \
    -e "s/__EXECUTABLE__/$EXECUTABLE/g" \
    -e "s/__BUNDLE_ID__/$BUNDLE_ID/g" \
    -e "s/__VERSION__/$VERSION/g" \
    scripts/Info.plist.template > "$APP_DIR/Contents/Info.plist"

echo "▸ Signing…"
scripts/sign-app.sh "$APP_DIR"

echo "✓ Built $APP_DIR ($(du -sh "$APP_DIR" | cut -f1))"
echo "  Open with:  open \"$APP_DIR\""
