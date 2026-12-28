# NetPulse

NetPulse is a Windows desktop app that shows live per-app internet usage and can cut or reconnect internet access for selected apps with Windows Firewall rules.

[فارسی](README.fa.md)

## Features

- Live download/upload speed and total usage per app and process.
- Daily history, hourly chart, CSV/JSON export and backup.
- Cut and reconnect internet for selected apps (Windows Firewall rules, per-user proxy handling).
- Safe data files: schema checks, `.bak` recovery, automatic backup before cleanup, NetWatch to NetPulse migration.
- Updates:
  - **NSIS installer:** in-app background update check, version and release notes, download and install only after user confirmation, Ed25519-signed update manifest, SHA-512 verification, cancel and retry.
  - **Portable build:** check and announce a new version only. It never downloads or installs anything. Get the new file from GitHub Releases and replace it yourself.

## Download

Get the files from [GitHub Releases](https://github.com/Abolfazl450/NetPulse/releases):

- `NetPulse-Setup-1.0.0.exe` - installer (NSIS, per-user).
- `NetPulse-1.0.0-portable.exe` - portable, no installation.
- `latest.yml` and `NetPulse-Setup-1.0.0.exe.blockmap` - files used by the NSIS update check.

> **Windows warning:** the release files are not signed with an Authenticode certificate yet. Windows may show an "Unknown publisher" warning. Check the SHA-256 hashes in the release notes or `release/SHA256SUMS.txt` before running a file.

## User data

User data is stored in `%APPDATA%\NetPulse` and is kept across updates and portable file replacement. Data files are validated on load; a corrupt file is kept in `backups/` and recovered from its `.bak` copy when possible.

## Run from source

Requirements: Windows 10/11 x64, Node.js 22 or newer, Python 3.14 with `psutil` in `.venv`.

```powershell
npm install
npm start
```

## Build release files

```powershell
# NSIS + portable, final folders dist/portable and dist/setup
npm run dist

# one target only
npm run dist:nsis
npm run dist:portable
```

The NSIS update manifest is signed with Ed25519. Provide the private key in one of these ways:

- `NETPULSE_UPDATE_SIGN_KEY` - base64 encoded PEM (recommended for CI Secrets).
- `NETPULSE_UPDATE_SIGN_KEY_FILE` - path to a PEM file.
- Local build only: `secrets/update-signing-key.pem` (ignored by Git and never packed).

The public key is embedded in `update-core.js`. The public key fingerprint and current build information are in `release/VERSION.md` and `release/BUILD_INFO.json`.

Dist structure after a build:

```text
dist/
├── portable/
│   ├── NetPulse-1.0.0-portable.exe
│   └── README.txt
└── setup/
    ├── NetPulse-Setup-1.0.0.exe
    ├── latest.yml
    ├── NetPulse-Setup-1.0.0.exe.blockmap
    └── README.txt
```

Release preparation files (notes, checklist, hashes, guides) are in `release/`. Executables are never stored in `release/`.

## Tests

```powershell
npm test
```

- Unit tests: `tests/unit/update-core.test.js` (manifest signature, SHA-512, paths, versions, URLs).
- UI integration tests: `tests/integration/update-ui.test.cjs` (real Electron with a local HTTP server, temporary user data, NSIS and portable flows; no installer is executed).
- Release checks: `tests/integration/verify-release.test.js` (dist structure, signed manifest, hashes, secrets scan).
- Reports are written to `tests/reports/last-run.txt`.

Tests use temporary folders and a local server. They do not change the real user data, the system proxy or firewall rules. See `tests/README.md`.

## Project layout

- `main.js` - Electron main process, data storage, firewall/proxy control, update logic.
- `preload.js` - safe IPC bridge for the page.
- `update-core.js` - Ed25519 manifest signing/verification and SHA-512 helpers.
- `renderer/` - UI files, themes and translations (Persian/English).
- `collector/collector.py` - Python traffic collector (Windows).
- `build/` - build scripts and build resources.
- `tests/` - tests, test scripts and reports.
- `release/` - release notes, changelog, checklist and guides.
- `dist/` - final release files only (generated, not committed).
- `secrets/` - local private key (ignored, never committed or packed).

## Security

- Update manifest is verified with Ed25519 before check, download and install.
- The downloaded installer SHA-512 is verified before install.
- Updates use HTTPS and the official GitHub Releases feed of this project.
- See [SECURITY.md](SECURITY.md) for key handling and reporting a vulnerability.

## Links

- Repository: https://github.com/Abolfazl450/NetPulse
- Issues: https://github.com/Abolfazl450/NetPulse/issues
- Releases: https://github.com/Abolfazl450/NetPulse/releases

## License

MIT - see [LICENSE](LICENSE). Dependency licenses were reviewed; all production dependencies use MIT or ISC licenses.
