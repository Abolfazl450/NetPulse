# Security Policy

## Supported versions

Security fixes are provided for the latest published release of NetPulse (currently 1.0.x).

## Reporting a vulnerability

Please report security problems privately. Use the GitHub "Report a vulnerability" (Security Advisory) form of this repository, or contact the maintainer through GitHub. Do not open a public issue with exploit details before a fix is available.

Include the affected version, steps to reproduce, and the possible impact.

## Update security (NSIS build)

NetPulse uses `electron-updater` 6.8.11 with the generic provider on Windows. Because electron-builder 26.18.0 (stable) and electron-updater 6.8.x do not provide built-in Ed25519 signing of `latest.yml` (that feature is only in the v27 pre-release line), NetPulse adds an app-level signature check that stays compatible with the current stable toolchain:

1. **Ed25519 signed update manifest.** `latest.yml` starts with this comment line:

   ```text
   # netpulse-ed25519-signature: <base64 Ed25519 signature>
   ```

   The signature covers every byte after that first line. The app verifies it with the Ed25519 public key embedded in `update-core.js` before it accepts any update information. An unsigned, modified, or wrongly signed manifest is rejected before a download starts or before an install starts.

2. **Manifest consistency.** After the signed manifest passes, `electron-updater` reads `latest.yml`. The app requires the version, installer name, SHA-512 and size returned by `electron-updater` to match the signed manifest. If they differ, the update is rejected. This protects against a server or network swap between the two reads.

3. **HTTPS only.** In the packaged NSIS build the feed URL is fixed to `https://github.com/Abolfazl450/NetPulse/releases/latest/download`. The app refuses a packaged feed URL that is not HTTPS on `github.com/Abolfazl450/NetPulse/releases/...`.

4. **SHA-512 verification.** `electron-updater` checks the SHA-512 while downloading. NetPulse checks the SHA-512 of the downloaded file again before it shows the install confirmation and again right before it starts the installer.

5. **Explicit user action.** `autoDownload` and `autoInstallOnAppQuit` are off. Download starts only from the user's button. The installer starts only after a second confirmation button. Cancel aborts the active updater request and closes updater connections.

6. **Data safety before install.** Before the installer starts, the normal quit cleanup runs: firewall rules are removed, the proxy is restored, history/totals/settings/icons are saved, and the collector is stopped. The NSIS installer runs with `--updated` and keeps `%APPDATA%\NetPulse` (`deleteAppDataOnUninstall: false`).

### Signing key

- The private key is Ed25519 (PKCS#8 PEM). It must be kept only in a secure build environment or CI Secrets (`NETPULSE_UPDATE_SIGN_KEY` as base64 PEM, or `NETPULSE_UPDATE_SIGN_KEY_FILE`).
- The local build key `secrets/update-signing-key.pem` is ignored by Git and is not part of the app package or `dist`.
- The public key is embedded in `update-core.js`. Its SHA-256 fingerprint (SPKI DER) is listed in `release/VERSION.md`.
- The build fails for NSIS if no signing key is available or if the key does not match the embedded public key.
- Do not use a self-signed Authenticode certificate as a trusted publisher certificate.

### Authenticode

Authenticode signing of the EXE and installer is optional and currently not used (files are `NotSigned`). Windows may show an "Unknown publisher" warning. If a valid Authenticode certificate is configured later (`WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` or electron-builder signing options), electron-builder signs the files and records `publisherName` in `app-update.yml`; `electron-updater` then also verifies the Authenticode signature. Ed25519 manifest verification and SHA-512 checks stay active in both cases.

## Portable build

The portable build only performs an update check with the public GitHub Releases API and shows a notice. It does not use the NSIS updater, does not download the installer, does not run an update helper, and does not modify its own folder.

## Tests

Tests do not use real user data, the real system proxy, or the real firewall rules. They use temporary `--user-data-dir` and `LOCALAPPDATA` folders and a local HTTP server. The integration tests never click the final install button on a valid file (they only check that a modified file is rejected before install), so no installer is executed by the test suite.

## Dependency licenses

Production dependencies use permissive licenses: `electron-updater` (MIT), `js-yaml` (MIT), `semver` (ISC), `fs-extra` (MIT), `lazy-val` (MIT), `lodash.isequal` (MIT), `lodash.escaperegexp` (MIT), `tiny-typed-emitter` (MIT), `builder-util-runtime` (MIT), Electron (MIT), electron-builder (MIT). NetPulse is released under MIT.
