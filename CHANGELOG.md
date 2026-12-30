# Changelog

All notable changes to NetPulse are listed here.

## [1.0.1] - 2026-12-30

### Fixed

- Correct system download/upload deltas and reject impossible adapter counter jumps and malformed UDP sizes.
- Correct TCP EStats counters (download bytes instead of segment count) and include the process start time in connection and process identity keys.
- Track live usage per Windows boot session in `session.json`: it survives NetPulse and collector restarts within the same boot and resets after a real Windows restart. Daily history is kept.
- Added a reliable first-run language choice (Persian/English); existing installs with a valid language keep their setting, while missing or invalid settings show the choice.
- Updated UI labels for current-session and current-run usage and the reset confirmation.

### Changed

- Version bumped to 1.0.1.

## [1.0.0] - 2026-12-28

Build Date: 2026-12-29

### Added

- Live per-app internet usage monitor with download/upload rate, daily history and hourly chart.
- Cut and reconnect internet for selected apps with Windows Firewall rules, timed cut, hotkey and proxy handling.
- Independent Firewall app list separate from Live Traffic; running Chrome and Firefox are listed even behind a local proxy; processes of one executable are merged into one row; sensitive Windows system processes and paths are protected and cannot be cut.
- History export (CSV/JSON), manual backup and automatic backup before history cleanup.
- Data validation and recovery: schema checks, `.bak` recovery and corrupt file preservation in `backups/`.
- History retention setting (`historyDays`, default 366 days) and history size limit with backup.
- App icon cache limit and cleanup.
- NSIS in-app update system with `electron-updater` 6.8.11:
  - background check, manual check in Settings, current/new version and release notes;
  - download only after user click, progress percentage, cancel and retry;
  - Ed25519 signed `latest.yml` verification, matching of signed manifest with updater info, SHA-512 verification before and after download;
  - explicit install confirmation, cleanup before install, installer runs after NetPulse closes, user data preserved.
- Portable update notice: startup check, Persian/English notice, "View new version" opens the official GitHub Releases page, "Later" closes it, manual check in Settings; no download or auto install.
- Release build script `build/build-release.js` that produces only `dist/portable` and `dist/setup`, signs `latest.yml`, writes README files, hashes and `release/BUILD_INFO.json`.
- Tests folder with unit tests, real Electron integration tests (local server) and release verification tests.
- Public repository files: README (English/Persian), MIT LICENSE, SECURITY.md, CHANGELOG.md, release guides and checklist.

### Security

- Update manifest is signed with Ed25519; public key is embedded in the app, private key stays outside the package and Git.
- Update feed uses HTTPS on GitHub; manifest and SHA-512 are checked before download and before install.
- Authenticode is optional and not used yet; release files are reported as `NotSigned`.
