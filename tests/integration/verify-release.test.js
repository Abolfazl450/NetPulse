'use strict';

/* Verifies the final dist folders, signed update manifest, hashes and release
   metadata. Run after `npm run dist`. It never modifies dist or release. */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const core = require('../../update-core');

const root = path.join(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;

if (!fs.existsSync(path.join(root, 'dist'))) {
  process.stdout.write('SKIP dist is not built\n');
  process.exit(0);
}

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    process.stdout.write(`PASS ${name}\n`);
  } catch (err) {
    failed += 1;
    process.stdout.write(`FAIL ${name}: ${err.message}\n`);
  }
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const dist = path.join(root, 'dist');
const portableDir = path.join(dist, 'portable');
const setupDir = path.join(dist, 'setup');
const portableName = `NetPulse-${version}-portable.exe`;
const setupName = `NetPulse-Setup-${version}.exe`;

check('dist contains only portable/ and setup/', () => {
  const entries = fs.readdirSync(dist, { withFileTypes: true });
  const names = entries.map((e) => `${e.isDirectory() ? 'd' : 'f'}:${e.name}`).sort();
  assert.deepStrictEqual(names, ['d:portable', 'd:setup']);
});

check('dist/portable contains only the portable exe and README.txt', () => {
  const names = fs.readdirSync(portableDir).sort();
  assert.deepStrictEqual(names, ['README.txt', portableName].sort());
});

check('dist/setup contains only installer, latest.yml, blockmap and README.txt', () => {
  const names = fs.readdirSync(setupDir).sort();
  assert.deepStrictEqual(names, ['README.txt', 'latest.yml', setupName, `${setupName}.blockmap`].sort());
});

check('no test, source, log or temporary files in dist', () => {
  const allowed = new Set([
    'portable',
    `portable/${portableName}`,
    'portable/README.txt',
    'setup',
    `setup/${setupName}`,
    `setup/${setupName}.blockmap`,
    'setup/latest.yml',
    'setup/README.txt'
  ]);
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(dist, full).replace(/\\/g, '/');
      assert.ok(allowed.has(rel), `unexpected file ${rel}`);
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(dist);
});

check('latest.yml Ed25519 signature verifies with the public key in the app', () => {
  const raw = fs.readFileSync(path.join(setupDir, 'latest.yml'));
  const result = core.verifyManifestBytes(raw, core.UPDATE_MANIFEST_PUBLIC_KEY);
  assert.strictEqual(result.ok, true, result.error);
  assert.strictEqual(result.manifest.version, version);
  assert.strictEqual(result.manifest.path, setupName);
});

check('latest.yml SHA-512 matches the installer and is a valid base64 SHA-512', () => {
  const raw = fs.readFileSync(path.join(setupDir, 'latest.yml'));
  const result = core.verifyManifestBytes(raw, core.UPDATE_MANIFEST_PUBLIC_KEY);
  const installer = path.join(setupDir, setupName);
  const actual = crypto.createHash('sha512').update(fs.readFileSync(installer)).digest('base64');
  assert.strictEqual(result.manifest.sha512, actual);
  assert.strictEqual(result.manifest.size, fs.statSync(installer).size);
});

check('README.txt hashes match the executables', () => {
  const portableReadme = fs.readFileSync(path.join(portableDir, 'README.txt'), 'utf8');
  const setupReadme = fs.readFileSync(path.join(setupDir, 'README.txt'), 'utf8');
  const portableHash = sha256(path.join(portableDir, portableName));
  const setupHash = sha256(path.join(setupDir, setupName));
  assert.ok(portableReadme.includes(portableHash));
  assert.ok(setupReadme.includes(setupHash));
});

check('release/BUILD_INFO.json matches dist and records signature status', () => {
  const info = JSON.parse(fs.readFileSync(path.join(root, 'release', 'BUILD_INFO.json'), 'utf8'));
  assert.strictEqual(info.version, version);
  assert.strictEqual(info.portableSha256, sha256(path.join(portableDir, portableName)));
  assert.strictEqual(info.setupSha256, sha256(path.join(setupDir, setupName)));
  assert.strictEqual(info.portableSize, fs.statSync(path.join(portableDir, portableName)).size);
  assert.strictEqual(info.setupSize, fs.statSync(path.join(setupDir, setupName)).size);
  assert.strictEqual(info.manifestVerified, true);
  assert.ok(info.portableSignature && info.portableSignature.status);
  assert.ok(info.setupSignature && info.setupSignature.status);
});

check('release/ contains no executables and no private key material', () => {
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      assert.ok(!/\.(exe|msi|dll|pem|key|pfx|p12)$/i.test(entry.name), `unexpected release file ${entry.name}`);
      const text = fs.readFileSync(full, 'utf8');
      assert.ok(!/BEGIN .*PRIVATE KEY/.test(text), `private key in ${entry.name}`);
    }
  };
  walk(path.join(root, 'release'));
});

check('secrets are ignored and excluded from the app package', () => {
  const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  assert.ok(/^secrets\/$/m.test(gitignore));
  const files = pkg.build.files || [];
  assert.ok(!files.some((item) => String(item).includes('secrets')), 'secrets must not be in build.files');
  assert.ok(!files.some((item) => String(item).includes('tests')), 'tests must not be in build.files');
  assert.ok(!files.some((item) => String(item).includes('release')), 'release must not be in build.files');
  assert.ok(files.includes('update-core.js'));
});

check('source and release files contain no obvious secrets', () => {
  const scanDirs = [
    path.join(root, 'main.js'),
    path.join(root, 'preload.js'),
    path.join(root, 'update-core.js'),
    path.join(root, 'build', 'build-release.js'),
    path.join(root, 'renderer'),
    path.join(root, 'release')
  ];
  const secretPatterns = [
    /ghp_[A-Za-z0-9]{20,}/,
    /github_pat_[A-Za-z0-9_]{20,}/,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /CSC_KEY_PASSWORD\s*=\s*\S+/
  ];
  const scanFile = (file) => {
    const text = fs.readFileSync(file, 'utf8');
    for (const pattern of secretPatterns) assert.ok(!pattern.test(text), `secret pattern ${pattern} in ${path.relative(root, file)}`);
  };
  const scanPath = (item) => {
    const stat = fs.statSync(item);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(item, { withFileTypes: true })) scanPath(path.join(item, entry.name));
    } else if (/\.(js|cjs|json|md|html|css|txt|yml)$/i.test(item)) {
      scanFile(item);
    }
  };
  for (const item of scanDirs) scanPath(item);
});

process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exitCode = 1;
