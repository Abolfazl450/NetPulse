'use strict';

/* Builds the final release folders:
     dist/portable/  portable exe + README.txt
     dist/setup/     NSIS installer + latest.yml + blockmap + README.txt
   The NSIS update manifest is signed with Ed25519 before it is copied to
   dist/setup. The private key comes from NETPULSE_UPDATE_SIGN_KEY (base64
   PEM), NETPULSE_UPDATE_SIGN_KEY_FILE, or the local ignored file
   secrets/update-signing-key.pem. It is never copied into dist. */

const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const updateCore = require('../update-core');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const VERSION = String(pkg.version);
const STAGE_DIR = path.join(root, '.release-stage');
const DIST_DIR = path.join(root, 'dist');
const PORTABLE_DIR = path.join(DIST_DIR, 'portable');
const SETUP_DIR = path.join(DIST_DIR, 'setup');
const RELEASE_DIR = path.join(root, 'release');

function parseArgs() {
  const args = process.argv.slice(2);
  const options = { only: 'all' };
  for (const arg of args) {
    if (arg === '--only=nsis') options.only = 'nsis';
    else if (arg === '--only=portable') options.only = 'portable';
    else if (arg === '--only=all') options.only = 'all';
  }
  if (!['all', 'nsis', 'portable'].includes(options.only)) {
    throw new Error(`Unknown --only value: ${options.only}`);
  }
  return options;
}

function log(message) {
  process.stdout.write(`[release] ${message}\n`);
}

function readSigningKey() {
  if (process.env.NETPULSE_UPDATE_SIGN_KEY_FILE) {
    const file = path.resolve(root, process.env.NETPULSE_UPDATE_SIGN_KEY_FILE);
    return { source: 'env:NETPULSE_UPDATE_SIGN_KEY_FILE', pem: fs.readFileSync(file, 'utf8') };
  }
  if (process.env.NETPULSE_UPDATE_SIGN_KEY) {
    const raw = process.env.NETPULSE_UPDATE_SIGN_KEY.trim();
    const pem = raw.includes('-----BEGIN') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    return { source: 'env:NETPULSE_UPDATE_SIGN_KEY', pem };
  }
  const local = path.join(root, 'secrets', 'update-signing-key.pem');
  if (fs.existsSync(local)) {
    return { source: 'secrets/update-signing-key.pem', pem: fs.readFileSync(local, 'utf8') };
  }
  throw new Error(
    'No Ed25519 update signing key found. Set NETPULSE_UPDATE_SIGN_KEY (base64 PEM), ' +
      'NETPULSE_UPDATE_SIGN_KEY_FILE, or create secrets/update-signing-key.pem.'
  );
}

function sha256HexFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function sha512Base64File(file) {
  return crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
}

function authenticodeStatus(file) {
  const script = [
    `$s = Get-AuthenticodeSignature -LiteralPath '${String(file).replace(/'/g, "''")}'`,
    `[PSCustomObject]@{ Status = [string]$s.Status; StatusMessage = [string]$s.StatusMessage; Signer = if ($s.SignerCertificate) { [string]$s.SignerCertificate.Subject } else { '' } } | ConvertTo-Json -Compress`
  ].join('\n');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true
  });
  if (result.status !== 0) {
    return { status: 'Unknown', statusMessage: (result.stderr || 'Could not check signature').trim(), signer: '' };
  }
  try {
    const parsed = JSON.parse(String(result.stdout || '').trim());
    return {
      status: String(parsed.Status || 'Unknown'),
      statusMessage: String(parsed.StatusMessage || ''),
      signer: String(parsed.Signer || '')
    };
  } catch (err) {
    return { status: 'Unknown', statusMessage: 'Could not read signature status', signer: '' };
  }
}

function ensureDirectories() {
  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });
}

function runBuilder(only) {
  const args = [path.join(root, 'node_modules', 'electron-builder', 'cli.js'), '--win'];
  if (only !== 'all') args.push(only);
  args.push('--publish', 'never', '--config.directories.output=' + STAGE_DIR);
  log(`electron-builder ${args.slice(1).join(' ')}`);
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`electron-builder failed with exit code ${result.status}`);
  }
}

function readAndSignLatestYml(stageDir) {
  const latestPath = path.join(stageDir, 'latest.yml');
  if (!fs.existsSync(latestPath)) throw new Error('electron-builder did not write latest.yml');

  const bodyText = fs.readFileSync(latestPath, 'utf8');
  if (bodyText.startsWith(updateCore.UPDATE_SIGNATURE_PREFIX)) {
    throw new Error('latest.yml already contains a signature line');
  }
  let parsed;
  try {
    parsed = yaml.load(bodyText);
  } catch (err) {
    throw new Error(`latest.yml is not valid YAML: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('latest.yml has no data');
  if (String(parsed.version) !== VERSION) {
    throw new Error(`latest.yml version ${parsed.version} does not match package version ${VERSION}`);
  }

  const installerName = `NetPulse-Setup-${VERSION}.exe`;
  if (String(parsed.path) !== installerName) {
    throw new Error(`latest.yml path is not ${installerName}`);
  }
  const installerPath = path.join(stageDir, installerName);
  if (!fs.existsSync(installerPath)) throw new Error(`${installerName} was not built`);
  const actualSha512 = sha512Base64File(installerPath);
  if (String(parsed.sha512) !== actualSha512) {
    throw new Error('latest.yml sha512 does not match the built installer');
  }
  if (!Array.isArray(parsed.files) || parsed.files.length !== 1 || parsed.files[0].url !== installerName) {
    throw new Error('latest.yml files[] does not match the built installer');
  }
  if (String(parsed.files[0].sha512) !== actualSha512) {
    throw new Error('latest.yml files[0].sha512 does not match the built installer');
  }

  const keyInfo = readSigningKey();
  const publicKey = updateCore.publicKeyFromPrivate(keyInfo.pem);
  if (publicKey.trim() !== updateCore.UPDATE_MANIFEST_PUBLIC_KEY.trim()) {
    throw new Error('The signing key does not match the public key embedded in update-core.js');
  }
  const signed = updateCore.signManifestBody(Buffer.from(bodyText, 'utf8'), keyInfo.pem);
  const verification = updateCore.verifyManifestBytes(signed.signed, updateCore.UPDATE_MANIFEST_PUBLIC_KEY);
  if (!verification.ok) {
    throw new Error(`Signed latest.yml did not verify: ${verification.error}`);
  }
  if (verification.manifest.version !== VERSION || verification.manifest.sha512 !== actualSha512) {
    throw new Error('Signed latest.yml returned different data');
  }
  fs.writeFileSync(latestPath, signed.signed);

  return {
    installerName,
    installerPath,
    latestPath,
    blockmapPath: `${installerPath}.blockmap`,
    sha512Base64: actualSha512,
    manifestSignature: signed.signature.toString('base64'),
    signingKeySource: keyInfo.source
  };
}

function writeText(file, text) {
  fs.writeFileSync(file, text.replace(/\r\n/g, '\n'), 'utf8');
}

function portableReadme(info) {
  return `NetPulse ${VERSION} - Portable
==============================

این پوشه نسخهٔ Portable برنامهٔ نت پلاس است و برای انتشار آماده است.
This folder is the ready-to-publish portable build of NetPulse.

اجرا / Run:
- فایل ${info.portableName} را اجرا کنید. نیازی به نصب نیست.
- Run ${info.portableName}. No installation is needed.

به‌روزرسانی / Update:
- نسخهٔ Portable فقط نسخهٔ جدید را بررسی و اطلاع‌رسانی می‌کند.
- در صورت وجود نسخهٔ جدید، فایل جدید را از صفحهٔ Releases دریافت کنید و این فایل را جایگزین کنید.
- The portable build only checks for and announces a new version.
- Download the new file from the GitHub Releases page and replace this file yourself.
- این نسخه دانلود، نصب یا جایگزینی خودکار انجام نمی‌دهد.
- This build does not download, install or replace anything automatically.

داده‌های کاربر / User data:
- داده‌ها در %APPDATA%\\NetPulse نگهداری می‌شوند و با جایگزینی فایل پاک نمی‌شوند.
- User data stays in %APPDATA%\\NetPulse and is not removed when the exe is replaced.

امضا / Signature:
- وضعیت Authenticode: ${info.portableSignature.status}${info.portableSignature.signer ? ` (${info.portableSignature.signer})` : ''}
- اگر ویندوز هشدار «ناشر ناشناس» نشان داد، این پیام به دلیل نبود گواهی Authenticode است.
- Windows may show an "Unknown publisher" warning because no Authenticode certificate is used.

SHA-256:
${info.portableSha256}  ${info.portableName}

صفحهٔ انتشار / Releases:
${updateCore.UPDATE_RELEASES_PAGE}
`;
}

function setupReadme(info) {
  return `NetPulse ${VERSION} - Setup / NSIS
=================================

این پوشه شامل نصب‌کنندهٔ NSIS و فایل‌های لازم برای به‌روزرسانی داخل برنامه است.
This folder contains the NSIS installer and the files needed for in-app updates.

فایل‌ها / Files:
- ${info.setupName}  (Installer)
- latest.yml  (امضاشده با Ed25519 / Ed25519-signed update manifest)
- ${info.setupName}.blockmap  (Blockmap همان Build / blockmap of the same build)

نصب / Install:
- فایل ${info.setupName} را اجرا کنید و مسیر نصب را انتخاب کنید.
- Run ${info.setupName} and choose the installation folder.
- داده‌های کاربر در %APPDATA%\\NetPulse حفظ می‌شوند.
- User data in %APPDATA%\\NetPulse is kept.

انتشار GitHub / GitHub release assets:
- هر سه فایل ${info.setupName} و latest.yml و ${info.setupName}.blockmap را در یک Release عمومی قرار دهید.
- Upload all three files (${info.setupName}, latest.yml, ${info.setupName}.blockmap) to the same public GitHub Release.
- فایل‌های latest.yml و blockmap باید متعلق به همین نسخه باشند.
- latest.yml and the blockmap must belong to this exact installer version.
- آدرس بررسی به‌روزرسانی: ${updateCore.UPDATE_FEED_URL}
- Update feed: ${updateCore.UPDATE_FEED_URL}

امنیت آپدیت / Update security:
- امضای Ed25519 فایل latest.yml: معتبر (با کلید عمومی داخل برنامه بررسی شد).
- Ed25519 signature of latest.yml: valid (checked with the public key embedded in the app).
- SHA-512 نصب‌کننده در latest.yml ثبت و در Build بررسی شد.
- Installer SHA-512 is recorded in latest.yml and was checked at build time.
- برنامه پیش از دانلود و پیش از نصب، Manifest را بررسی می‌کند و SHA-512 فایل دانلودشده را دوباره بررسی می‌کند.
- The app verifies the manifest before download and before install, and checks the SHA-512 of the downloaded file again.
- دانلود فقط با انتخاب کاربر شروع می‌شود.
- Download starts only after the user clicks the button.

امضا / Authenticode:
- وضعیت Authenticode نصب‌کننده: ${info.setupSignature.status}${info.setupSignature.signer ? ` (${info.setupSignature.signer})` : ''}
- Authenticode امضا نشده است؛ ویندوز ممکن است هشدار «ناشر ناشناس» نشان دهد.
- Authenticode is not signed; Windows may show an "Unknown publisher" warning.

SHA-256:
${info.setupSha256}  ${info.setupName}

SHA-512 (base64, same as latest.yml):
${info.sha512Base64}

صفحهٔ انتشار / Releases:
${updateCore.UPDATE_RELEASES_PAGE}
`;
}

function main() {
  const options = parseArgs();
  ensureDirectories();

  log('preparing Python runtime');
  const prep = spawnSync(process.execPath, [path.join(__dirname, 'prepare-python.js')], {
    cwd: root,
    stdio: 'inherit'
  });
  if (prep.status !== 0) throw new Error('prepare-python.js failed');

  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });

  try {
    runBuilder(options.only);

    if (options.only === 'all' || options.only === 'portable') {
      const portableName = `NetPulse-${VERSION}-portable.exe`;
      const source = path.join(STAGE_DIR, portableName);
      if (!fs.existsSync(source)) throw new Error(`${portableName} was not built`);
      fs.rmSync(PORTABLE_DIR, { recursive: true, force: true });
      fs.mkdirSync(PORTABLE_DIR, { recursive: true });
      fs.copyFileSync(source, path.join(PORTABLE_DIR, portableName));
      log(`portable copied to ${path.relative(root, path.join(PORTABLE_DIR, portableName))}`);
    }

    let nsisInfo = null;
    if (options.only === 'all' || options.only === 'nsis') {
      nsisInfo = readAndSignLatestYml(STAGE_DIR);
      const blockmapPath = nsisInfo.blockmapPath;
      if (!fs.existsSync(blockmapPath)) throw new Error('NSIS blockmap was not built');
      fs.rmSync(SETUP_DIR, { recursive: true, force: true });
      fs.mkdirSync(SETUP_DIR, { recursive: true });
      fs.copyFileSync(nsisInfo.installerPath, path.join(SETUP_DIR, nsisInfo.installerName));
      fs.copyFileSync(nsisInfo.latestPath, path.join(SETUP_DIR, 'latest.yml'));
      fs.copyFileSync(blockmapPath, path.join(SETUP_DIR, `${nsisInfo.installerName}.blockmap`));
      log(`setup copied and signed to ${path.relative(root, SETUP_DIR)}`);
    }

    if (options.only === 'all') {
      // remove old staging/build outputs from dist; only the two release folders stay
      for (const entry of fs.readdirSync(DIST_DIR)) {
        if (entry === 'portable' || entry === 'setup') continue;
        fs.rmSync(path.join(DIST_DIR, entry), { recursive: true, force: true });
      }
    }

    const info = {
      version: VERSION,
      generatedAt: new Date().toISOString(),
      signingKeySource: nsisInfo ? nsisInfo.signingKeySource : '',
      manifestSignature: nsisInfo ? nsisInfo.manifestSignature : '',
      sha512Base64: nsisInfo ? nsisInfo.sha512Base64 : '',
      setupName: `NetPulse-Setup-${VERSION}.exe`,
      portableName: `NetPulse-${VERSION}-portable.exe`
    };

    if (fs.existsSync(path.join(PORTABLE_DIR, info.portableName))) {
      const portablePath = path.join(PORTABLE_DIR, info.portableName);
      info.portableSize = fs.statSync(portablePath).size;
      info.portableSha256 = sha256HexFile(portablePath);
      info.portableSignature = authenticodeStatus(portablePath);
      writeText(
        path.join(PORTABLE_DIR, 'README.txt'),
        portableReadme({ ...info, portableSignature: info.portableSignature })
      );
    }

    if (nsisInfo && fs.existsSync(path.join(SETUP_DIR, info.setupName))) {
      const setupPath = path.join(SETUP_DIR, info.setupName);
      info.setupSize = fs.statSync(setupPath).size;
      info.setupSha256 = sha256HexFile(setupPath);
      info.setupSignature = authenticodeStatus(setupPath);
      const verification = updateCore.verifyManifestBytes(
        fs.readFileSync(path.join(SETUP_DIR, 'latest.yml')),
        updateCore.UPDATE_MANIFEST_PUBLIC_KEY
      );
      if (!verification.ok) throw new Error(`dist/setup/latest.yml failed verification: ${verification.error}`);
      info.manifestVerified = verification.manifest.version === VERSION && verification.manifest.sha512 === info.sha512Base64;
      if (!info.manifestVerified) throw new Error('dist/setup/latest.yml does not match the installer');
      writeText(
        path.join(SETUP_DIR, 'README.txt'),
        setupReadme({ ...info, setupSignature: info.setupSignature })
      );
    }

    // release metadata (never contains the private key or executables)
    const metadataPath = path.join(RELEASE_DIR, 'BUILD_INFO.json');
    let previous = {};
    try {
      previous = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    } catch (err) {
      previous = {};
    }
    const merged = { ...previous, ...info, version: VERSION };
    if (options.only === 'portable') {
      delete merged.setupName;
      delete merged.setupSize;
      delete merged.setupSha256;
      delete merged.setupSignature;
      delete merged.manifestSignature;
      delete merged.sha512Base64;
    }
    writeText(metadataPath, `${JSON.stringify(merged, null, 2)}\n`);

    const hashLines = [];
    if (merged.portableSha256) hashLines.push(`${merged.portableSha256}  dist/portable/${merged.portableName}`);
    if (merged.setupSha256) {
      hashLines.push(`${merged.setupSha256}  dist/setup/${merged.setupName}`);
    }
    writeText(path.join(RELEASE_DIR, 'SHA256SUMS.txt'), `${hashLines.join('\n')}\n`);

    log('done');
    log(`portable: ${info.portableSize || '-'} bytes, sha256 ${info.portableSha256 || '-'}`);
    log(`setup: ${info.setupSize || '-'} bytes, sha256 ${info.setupSha256 || '-'}`);
    log(`authenticode portable: ${info.portableSignature ? info.portableSignature.status : '-'}`);
    log(`authenticode setup: ${info.setupSignature ? info.setupSignature.status : '-'}`);
    log(`manifest signature verified: ${info.manifestVerified === true}`);
  } finally {
    fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  process.stderr.write(`[release] ERROR: ${err.message}\n`);
  process.exit(1);
}
