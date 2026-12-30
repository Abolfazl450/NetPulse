# NetPulse tests

Tests use temporary folders and a local HTTP server. They do not change real user data, the system proxy, or the Windows Firewall rules.

## Run

```powershell
npm test
```

Or run one test file:

```powershell
node tests/unit/update-core.test.js
node tests/integration/update-ui.test.cjs
node tests/integration/verify-release.test.js
```

The runner writes its report to `tests/reports/last-run.txt`.

## Files

- `run-tests.js` - runs all tests and writes the report.
- `unit/update-core.test.js` - Ed25519 manifest verification, SHA-512, safe installer names, version comparison and GitHub release URL checks.
- `unit/block-guard.test.js` - firewall app guard: valid executable paths, protection of Windows processes (System, svchost.exe, lsass.exe, services.exe, csrss.exe, winlogon.exe, smss.exe, ...) and files in Windows\System32/SysWOW64, selection cleanup, duplicate collapse and process merging.
- `integration/firewall-guard.test.cjs` - starts the real Electron app with a temporary user data folder and tests the Firewall app list with the active local proxy: process source lists Chrome and Firefox with one row per exe, protected rows are disabled and show a reason, tampered `block.json` and forged `blockSet` requests with protected or invalid paths are rejected, and valid selection stays saved. It never calls Cut/Reconnect, so it changes no firewall rule or proxy setting.
- `integration/app-behavior.test.cjs` - first-run language gate with fresh, legacy-valid and invalid settings; Windows boot session loading, same-boot keep and old-boot reset.
- `integration/update-ui.test.cjs` - starts the real Electron app with a temporary `--user-data-dir` and `LOCALAPPDATA`, `--no-proxy-server` and a local HTTP server. Tests:
  - portable: startup notice, selected language, Later, manual check, no download request;
  - NSIS: modified signed manifest is rejected before download;
  - NSIS: download progress, cancel (request aborted), retry, SHA-512 verification, install confirmation, and install blocked if the downloaded file changes after verification;
  - NSIS: a valid manifest swapped between two checks is rejected.
  The test never runs the final installer.
- `integration/verify-release.test.js` - checks the final `dist/` layout, `latest.yml` Ed25519 signature against the public key in the app, SHA-512 consistency, README hashes, `release/BUILD_INFO.json`, no executables or private key in `release/`, secrets exclusion and a basic secrets scan.
- `reports/` - test reports (generated).
- `tmp/` - temporary test files, if any (ignored).

## Notes

- Test-only environment variables (`NETPULSE_UPDATE_TEST_NSIS`, `NETPULSE_UPDATE_TEST_FEED_URL`, `NETPULSE_UPDATE_TEST_API_URL`, `NETPULSE_UPDATE_TEST_PUBLIC_KEY_FILE`) are accepted only when the app is not packaged (`!app.isPackaged`). Packaged builds ignore them.
- The NSIS integration test writes a temporary `app-update.yml` in its temporary user data folder and uses a temporary Ed25519 key pair; the real private key is not used by tests.
- No test installs, updates, or removes NetPulse on the system.
