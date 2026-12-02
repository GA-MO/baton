#!/usr/bin/env bash
# Sign an .app bundle with a stable code signing identity, so macOS keeps its
# privacy permissions (Full Disk Access) across rebuilds; see "Signing" in
# README.md.
#
#   app/scripts/sign-app.sh build/Baton.app
#
# BATON_SIGN_IDENTITY  certificate name (default "Baton Local Signing");
#                      "-" signs ad-hoc on purpose.
# BATON_SIGN_KEYCHAIN  keychain to find it in (default: the search list).
#
# A named identity that is missing fails the build. When the default one is
# missing (no make-signing-cert.sh yet), the app is signed ad-hoc with a warning.
set -euo pipefail

APP="${1:?usage: sign-app.sh <path to .app>}"
IDENTITY="${BATON_SIGN_IDENTITY:-Baton Local Signing}"
KEYCHAIN_ARGS=()
[ -n "${BATON_SIGN_KEYCHAIN:-}" ] && KEYCHAIN_ARGS=(--keychain "$BATON_SIGN_KEYCHAIN")

if [ "$IDENTITY" != "-" ] && ! security find-identity -p codesigning ${BATON_SIGN_KEYCHAIN:+"$BATON_SIGN_KEYCHAIN"} | grep -qF "\"$IDENTITY\""; then
    if [ -n "${BATON_SIGN_IDENTITY:-}" ]; then
        echo "No code signing identity \"$IDENTITY\" in the keychain." >&2
        exit 1
    fi
    echo "⚠ No \"$IDENTITY\" identity, so signing ad-hoc. macOS will see this build as" >&2
    echo "  a new app and ask for Full Disk Access again. Run app/scripts/make-signing-cert.sh once." >&2
    IDENTITY="-"
fi

codesign --force --deep --sign "$IDENTITY" ${KEYCHAIN_ARGS[@]+"${KEYCHAIN_ARGS[@]}"} "$APP"
codesign --verify --deep --strict "$APP"
[ "$IDENTITY" = "-" ] && SIGNED_WITH="an ad-hoc signature" || SIGNED_WITH="\"$IDENTITY\""
echo "  Signed with $SIGNED_WITH; macOS matches it by:"
codesign -d -r- "$APP" 2>&1 | sed -n 's/^#* *designated => /    /p'
