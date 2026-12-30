# Changelog - NetPulse 1.0.1

Release date: 2026-12-30

## Fixed

- System and per-app usage calculation: correct TCP EStats byte counters, stable adapter keys and link-speed sanity validation, valid UDP datagram size check.
- Windows boot session tracking: live totals are stored per boot and survive NetPulse/collector restarts without resetting or multiplying; a new Windows boot starts from zero while daily history is kept.
- Per-process identity uses PID and exact process start time; closed processes and reused PIDs do not share counters.
- First-run language choice (Persian/English) with persistent `languageChosen`; legacy valid settings do not show it again, missing/invalid settings do.
- UI labels and reset confirmation updated for session/run usage.

## 1.0.0 - 2026-12-28

Build Date: 2026-12-29

## Added

- Live per-app internet usage monitoring (download/upload speed and totals).
- Daily history, hourly chart, CSV/JSON export, backup and restore safety.
- Cut/reconnect internet per app with Windows Firewall rules, timed cut, hotkey and proxy handling.
- Independent Firewall app list separate from Live Traffic; running Chrome and Firefox are listed even behind a local proxy; processes of one executable are merged into one row; sensitive Windows system processes and paths are protected and cannot be cut.
- Data validation, `.bak` recovery and corrupt file backup.
- NSIS in-app update system with `electron-updater` 6.8.11:
  - background and manual check, current/new version and release notes;
  - user-initiated download only, progress, cancel and retry;
  - Ed25519 signed `latest.yml`, matching signed manifest with updater info, SHA-512 check before and after download;
  - install confirmation, cleanup before install, installer runs after the app closes, user data kept.
- Portable update notice with "View new version" (GitHub Releases) and "Later"; no download or install.
- Release build script with exact `dist/portable` and `dist/setup` structure, signed manifest, README files, hashes and build info.
- Public open-source repository files: README (English/Persian), MIT LICENSE, SECURITY.md, CHANGELOG.md, release guides and test suite.

## Security

- Ed25519 update manifest signature; private key kept out of Git and release packages.
- SHA-512 verification and HTTPS GitHub feed; invalid manifest or hash blocks download/install.
- Authenticode not configured yet; files report `NotSigned` and Windows may show an "Unknown publisher" warning.
