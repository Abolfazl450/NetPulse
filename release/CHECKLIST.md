# Pre-release checklist / چک‌لیست قبل از انتشار

## Version and code

- [ ] `package.json` version is bumped (e.g. `1.0.1`).
- [ ] `CHANGELOG.md` and `release/CHANGELOG.md` are updated.
- [ ] `release/RELEASE_NOTES.md` is updated (this text goes into the signed `latest.yml`).
- [ ] No debug logs, test-only URLs or temporary files are in the source.
- [ ] `update-core.js` contains the correct `UPDATE_MANIFEST_PUBLIC_KEY` and feed URL.
- [ ] Private key is not in the source tree; `secrets/` is ignored by Git.

## Build

- [ ] Signing key is available: `NETPULSE_UPDATE_SIGN_KEY` or `NETPULSE_UPDATE_SIGN_KEY_FILE` in CI, or local `secrets/update-signing-key.pem`.
- [ ] `npm test` passes (unit, UI integration and release checks).
- [ ] `npm run dist` (or `npm run dist:nsis` / `npm run dist:portable`) finishes without errors.
- [ ] `dist/` contains only `portable/` and `setup/`.
- [ ] `dist/portable/` has only the portable EXE and `README.txt`.
- [ ] `dist/setup/` has only the NSIS installer, `latest.yml`, the installer `.blockmap` of the same version, and `README.txt`.
- [ ] `release/BUILD_INFO.json` and `release/SHA256SUMS.txt` are from this final build.
- [ ] Manifest signature in `latest.yml` is verified with the public key in the app (`verify-release.test.js`).
- [ ] `latest.yml` version and SHA-512 match the installer.
- [ ] Authenticode status is recorded correctly (`NotSigned` when no certificate is configured).

## GitHub release

- [ ] Release tag and title are the new version (e.g. `v1.0.1`).
- [ ] Release is published (not draft, not pre-release) so `/releases/latest/download/...` resolves to it.
- [ ] Assets uploaded together: installer EXE, `latest.yml`, installer `.blockmap`, portable EXE.
- [ ] `latest.yml` content is exactly the signed file from `dist/setup/`.
- [ ] Release description is prepared from `release/GITHUB_RELEASE.md` and includes SHA-256 hashes and the unsigned-build warning.
- [ ] Large files are Release Assets only, not committed to the source repository.
- [ ] After publishing, check that `https://github.com/Abolfazl450/NetPulse/releases/latest/download/latest.yml` returns the signed manifest.

## Manual checks (not automated)

- [ ] Run the portable EXE; check the update notice if a newer release exists and the "View new version" link opens GitHub Releases.
- [ ] Install the NSIS build on a clean VM; check the app starts and data is stored in `%APPDATA%\NetPulse`.
- [ ] Update from version N to N+1 using the NSIS build; confirm user data and settings are kept.
- [ ] Check Windows SmartScreen warning for unsigned files and confirm the documented warning is present in the release notes.
