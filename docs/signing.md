# Signing Baton.app

macOS remembers privacy permissions such as Full Disk Access by the app's *designated requirement*. An ad-hoc signature has no identity, so that requirement is the hash of this exact build (`codesign -d -r- Baton.app` prints `cdhash H"…"`). Every rebuild gets a new hash, macOS treats it as a different app, and the Full Disk Access switch that is still on no longer applies: you have to remove Baton from the list and add it again. A certificate fixes this. The requirement becomes `identifier "com.sbpdigital.baton" and certificate root = H"…"`, which every build signed with that certificate meets.

`build-app.sh` signs through `app/scripts/sign-app.sh` with the identity named by `BATON_SIGN_IDENTITY`, default `Baton Local Signing`. A free self-signed certificate is enough; it does not need to be trusted. Create it once per Mac, in your login keychain:

```bash
app/scripts/make-signing-cert.sh   # creates "Baton Local Signing"; run again, it changes nothing
app/scripts/build-app.sh           # prints the designated requirement it signed with
```

The first build may ask whether `codesign` can use the key: choose Always Allow. After the first build signed this way, remove Baton from Full Disk Access and add it once more. Later builds keep the permission. Without the certificate, `build-app.sh` signs ad-hoc and warns. To sign with another identity, such as an `Apple Development` one from Xcode, set `BATON_SIGN_IDENTITY` to its name; a named identity that is missing stops the build. `BATON_SIGN_IDENTITY=-` signs ad-hoc on purpose. Keep the certificate: a new one has a new hash, and macOS asks for Full Disk Access again.

The app has no Developer ID signature and is not notarized. A downloaded copy is quarantined, so open it the first time after `xattr -dr com.apple.quarantine /Applications/Baton.app`. Without a Developer ID signature macOS refuses the app's own notifications, so Baton posts them through AppleScript and they appear under Script Editor.
