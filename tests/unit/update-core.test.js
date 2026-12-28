'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const core = require('../../update-core');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`PASS ${name}\n`);
  } catch (err) {
    failed += 1;
    process.stdout.write(`FAIL ${name}: ${err.message}\n`);
  }
}

function makeKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
}

function makeManifestBody(overrides = {}) {
  const version = overrides.version || '1.2.3';
  const installerName = overrides.path || `NetPulse-Setup-${version}.exe`;
  const sha512 = overrides.sha512 || crypto.createHash('sha512').update('installer-bytes').digest('base64');
  const data = {
    version,
    files: [
      {
        url: overrides.fileUrl || installerName,
        sha512: overrides.fileSha512 || sha512,
        size: overrides.size || 123456
      }
    ],
    path: installerName,
    sha512,
    releaseDate: '2026-12-28T00:00:00.000Z',
    releaseNotes: overrides.releaseNotes || '# NetPulse\n- change one\n- change two'
  };
  if (overrides.raw) return overrides.raw;
  return yaml.dump(data, { lineWidth: 8000 });
}

async function main() {
  const keys = makeKeyPair();
  const other = makeKeyPair();
  const validBody = makeManifestBody();
  const signed = core.signManifestBody(Buffer.from(validBody, 'utf8'), keys.privatePem).signed;

  await test('embedded public key is a valid Ed25519 SPKI key', () => {
    const key = crypto.createPublicKey(core.UPDATE_MANIFEST_PUBLIC_KEY);
    assert.strictEqual(key.asymmetricKeyType, 'ed25519');
  });

  await test('publicKeyFromPrivate returns matching public key', () => {
    assert.strictEqual(core.publicKeyFromPrivate(keys.privatePem).trim(), keys.publicPem.trim());
  });

  await test('valid signed manifest verifies and parses', () => {
    const result = core.verifyManifestBytes(signed, keys.publicPem);
    assert.strictEqual(result.ok, true, result.error);
    assert.strictEqual(result.manifest.version, '1.2.3');
    assert.strictEqual(result.manifest.path, 'NetPulse-Setup-1.2.3.exe');
    assert.strictEqual(result.manifest.sha512.length, 88);
    assert.strictEqual(result.manifest.size, 123456);
    assert.ok(result.manifest.releaseNotes.includes('change one'));
  });

  await test('strings and Buffer input both verify', () => {
    assert.strictEqual(core.verifyManifestBytes(signed.toString('utf8'), keys.publicPem).ok, true);
    assert.strictEqual(core.verifyManifestBytes(Buffer.from(signed), keys.publicPem).ok, true);
  });

  await test('unsigned manifest is rejected as manifest-unsigned', () => {
    const result = core.verifyManifestBytes(Buffer.from(validBody, 'utf8'), keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-unsigned');
  });

  await test('manifest with signature marker but no signature is rejected', () => {
    const result = core.verifyManifestBytes(Buffer.from(`${core.UPDATE_SIGNATURE_PREFIX}\n${validBody}`, 'utf8'), keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-unsigned');
  });

  await test('tampered manifest body fails signature', () => {
    const tampered = Buffer.from(signed.toString('utf8').replace('1.2.3', '9.9.9'), 'utf8');
    const result = core.verifyManifestBytes(tampered, keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-signature-invalid');
  });

  await test('manifest signed by another key fails', () => {
    const result = core.verifyManifestBytes(signed, other.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-signature-invalid');
  });

  await test('malformed public key fails closed', () => {
    const result = core.verifyManifestBytes(signed, 'not a key');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-key');
  });

  await test('invalid SHA-512 format is rejected', () => {
    const body = makeManifestBody({ sha512: 'abc' });
    const bad = core.signManifestBody(Buffer.from(body, 'utf8'), keys.privatePem).signed;
    const result = core.verifyManifestBytes(bad, keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-sha512');
  });

  await test('path traversal installer name is rejected', () => {
    const body = makeManifestBody({
      path: '../../evil.exe',
      fileUrl: '../../evil.exe'
    });
    const bad = core.signManifestBody(Buffer.from(body, 'utf8'), keys.privatePem).signed;
    const result = core.verifyManifestBytes(bad, keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-path');
  });

  await test('installer name of another product is rejected', () => {
    const body = makeManifestBody({ path: 'Other-Setup-1.2.3.exe' });
    const bad = core.signManifestBody(Buffer.from(body, 'utf8'), keys.privatePem).signed;
    const result = core.verifyManifestBytes(bad, keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-path');
  });

  await test('misleading version file name is rejected', () => {
    const body = makeManifestBody({ version: '1.2.3', path: 'NetPulse-Setup-9.9.9.exe' });
    const bad = core.signManifestBody(Buffer.from(body, 'utf8'), keys.privatePem).signed;
    const result = core.verifyManifestBytes(bad, keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-path');
  });

  await test('invalid version is rejected', () => {
    const body = yaml.dump({
      version: 'latest',
      files: [{ url: 'NetPulse-Setup-1.2.3.exe', sha512: crypto.createHash('sha512').update('x').digest('base64') }],
      path: 'NetPulse-Setup-1.2.3.exe',
      sha512: crypto.createHash('sha512').update('x').digest('base64')
    });
    const bad = core.signManifestBody(Buffer.from(body, 'utf8'), keys.privatePem).signed;
    const result = core.verifyManifestBytes(bad, keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-version');
  });

  await test('files array mismatch is rejected', () => {
    const sha = crypto.createHash('sha512').update('installer-bytes').digest('base64');
    const body = yaml.dump({
      version: '1.2.3',
      files: [{ url: 'NetPulse-Setup-1.2.3.exe', sha512: crypto.createHash('sha512').update('other').digest('base64') }],
      path: 'NetPulse-Setup-1.2.3.exe',
      sha512: sha
    });
    const bad = core.signManifestBody(Buffer.from(body, 'utf8'), keys.privatePem).signed;
    const result = core.verifyManifestBytes(bad, keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-files');
  });

  await test('extra files entries are rejected', () => {
    const sha = crypto.createHash('sha512').update('installer-bytes').digest('base64');
    const body = yaml.dump({
      version: '1.2.3',
      files: [
        { url: 'NetPulse-Setup-1.2.3.exe', sha512: sha },
        { url: 'other.exe', sha512: sha }
      ],
      path: 'NetPulse-Setup-1.2.3.exe',
      sha512: sha
    });
    const bad = core.signManifestBody(Buffer.from(body, 'utf8'), keys.privatePem).signed;
    const result = core.verifyManifestBytes(bad, keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-files');
  });

  await test('oversized manifest is rejected', () => {
    const result = core.verifyManifestBytes(Buffer.alloc(core.MAX_MANIFEST_BYTES + 1), keys.publicPem);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'manifest-invalid');
  });

  await test('updateInfoMatchesManifest accepts matching info and rejects changes', () => {
    const verified = core.verifyManifestBytes(signed, keys.publicPem).manifest;
    const info = {
      version: verified.version,
      path: verified.path,
      sha512: verified.sha512,
      files: [{ url: verified.path, sha512: verified.sha512, size: verified.size }]
    };
    assert.strictEqual(core.updateInfoMatchesManifest(info, verified).ok, true);
    assert.strictEqual(core.updateInfoMatchesManifest({ ...info, version: '9.9.9' }, verified).ok, false);
    assert.strictEqual(core.updateInfoMatchesManifest({ ...info, sha512: 'x' }, verified).ok, false);
    assert.strictEqual(
      core.updateInfoMatchesManifest({ ...info, files: [{ url: verified.path, sha512: 'x', size: verified.size }] }, verified).ok,
      false
    );
    assert.strictEqual(
      core.updateInfoMatchesManifest({ ...info, files: [{ url: 'other.exe', sha512: verified.sha512, size: verified.size }] }, verified).ok,
      false
    );
  });

  await test('verifyFileSha512 validates content, mismatch and missing file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netpulse-hash-'));
    try {
      const file = path.join(dir, 'installer.exe');
      const content = Buffer.from('fake installer bytes');
      fs.writeFileSync(file, content);
      const good = crypto.createHash('sha512').update(content).digest('base64');
      const bad = crypto.createHash('sha512').update('other bytes').digest('base64');
      assert.strictEqual((await core.verifyFileSha512(file, good)).ok, true);
      const mismatch = await core.verifyFileSha512(file, bad);
      assert.strictEqual(mismatch.ok, false);
      assert.strictEqual(mismatch.error, 'file-sha512');
      const missing = await core.verifyFileSha512(path.join(dir, 'missing.exe'), good);
      assert.strictEqual(missing.ok, false);
      assert.strictEqual(missing.error, 'file-missing');
      const invalid = await core.verifyFileSha512(file, 'not-sha');
      assert.strictEqual(invalid.ok, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('compareVersions works on normal versions', () => {
    assert.strictEqual(core.compareVersions('1.0.1', '1.0.0'), 1);
    assert.strictEqual(core.compareVersions('v1.0.0', '1.0.0'), 0);
    assert.strictEqual(core.compareVersions('1.0.0', '1.1.0'), -1);
    assert.strictEqual(core.compareVersions('1.10.0', '1.9.9'), 1);
    assert.strictEqual(core.compareVersions('2.0.0', '2.0.0'), 0);
  });

  await test('release notes are limited and normalized', () => {
    const long = `line1\r\nline2\n${'x'.repeat(core.MAX_RELEASE_NOTES_LENGTH + 50)}`;
    const text = core.sanitizeReleaseNotes(long);
    assert.ok(text.length <= core.MAX_RELEASE_NOTES_LENGTH + 1);
    assert.ok(text.includes('line1\nline2'));
    assert.strictEqual(core.sanitizeReleaseNotes([{ note: 'a' }, { note: 'b' }]), 'a\n\nb');
    assert.strictEqual(core.sanitizeReleaseNotes(null), '');
  });

  await test('only official GitHub release page URLs are allowed', () => {
    assert.strictEqual(core.isSafeGithubReleasePage('https://github.com/Abolfazl450/NetPulse/releases'), true);
    assert.strictEqual(core.isSafeGithubReleasePage('https://github.com/Abolfazl450/NetPulse/releases/tag/v1.0.0'), true);
    assert.strictEqual(core.isSafeGithubReleasePage('http://github.com/Abolfazl450/NetPulse/releases'), false);
    assert.strictEqual(core.isSafeGithubReleasePage('https://github.com/other/NetPulse/releases'), false);
    /* another owner (including the old project path) must be rejected */
  assert.strictEqual(core.isSafeGithubReleasePage('https://github.com/aboli/NetPulse/releases'), false);
    assert.strictEqual(core.isSafeGithubReleasePage('https://github.com/Abolfazl450/NetPulse/../../evil'), false);
    assert.strictEqual(core.isSafeGithubReleasePage('javascript:alert(1)'), false);
  });

  await test('signing functions reject non-Ed25519 keys', () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    assert.throws(() => core.publicKeyFromPrivate(pem));
    assert.throws(() => core.signManifestBody(Buffer.from('x'), pem));
  });

  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exitCode = 1;
});
