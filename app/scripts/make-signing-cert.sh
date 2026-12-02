#!/usr/bin/env bash
# Create the self-signed code signing identity that sign-app.sh signs Baton.app
# with, once per Mac. A stable identity keeps Full Disk Access across rebuilds;
# see "Signing" in README.md. Run it yourself: it writes to a keychain.
#
#   app/scripts/make-signing-cert.sh                  # login keychain
#   app/scripts/make-signing-cert.sh --keychain PATH  # another keychain
#
# BATON_SIGN_IDENTITY names the certificate (default "Baton Local Signing").
# Running it again when the identity exists changes nothing.
set -euo pipefail

NAME="${BATON_SIGN_IDENTITY:-Baton Local Signing}"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
if [ "${1:-}" = "--keychain" ]; then
    KEYCHAIN="${2:?--keychain needs a path}"
fi

if security find-identity -p codesigning "$KEYCHAIN" | grep -qF "\"$NAME\""; then
    echo "✓ \"$NAME\" already exists in $KEYCHAIN; nothing to do."
    exit 0
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PASS="$(/usr/bin/openssl rand -hex 16)"

# LibreSSL's /usr/bin/openssl, not Homebrew's OpenSSL 3: `security import` reads
# its PKCS#12 encryption, and cannot read OpenSSL 3's default.
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
    -subj "/CN=$NAME" \
    -addext "basicConstraints=critical,CA:false" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=critical,codeSigning" \
    -keyout "$WORK/key.pem" -out "$WORK/cert.pem" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$WORK/key.pem" -in "$WORK/cert.pem" \
    -name "$NAME" -passout "pass:$PASS" -out "$WORK/identity.p12"

# -T lets codesign use the private key; nothing else can.
security import "$WORK/identity.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign >/dev/null

security find-identity -p codesigning "$KEYCHAIN" | grep -F "\"$NAME\""
echo "✓ Created \"$NAME\" in $KEYCHAIN. Build with app/scripts/build-app.sh."
