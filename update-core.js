'use strict';

/* Shared update security helpers for the app and the release build.
   The NSIS update manifest (latest.yml) is signed with Ed25519. The app
   verifies the signature and the SHA-512 of the downloaded installer before
   it starts the installer. The public key is part of the app; the private
   key is only used by the build script. */

const crypto = require('crypto');
const fs = require('fs');
const yaml = require('js-yaml');

const UPDATE_RELEASES_PAGE = 'https://github.com/Abolfazl450/NetPulse/releases';
const UPDATE_API_URL = 'https://api.github.com/repos/Abolfazl450/NetPulse/releases/latest';
const UPDATE_FEED_URL = 'https://github.com/Abolfazl450/NetPulse/releases/latest/download';
const UPDATE_SIGNATURE_PREFIX = '# netpulse-ed25519-signature: ';
const UPDATE_MANIFEST_PUBLIC_KEY =
  '-----BEGIN PUBLIC KEY-----\n' +
  'MCowBQYDK2VwAyEAlo2hvYXmb9iZlvZJodktOCf+BQ3oALaqSXqp4ELBRP4=\n' +
  '-----END PUBLIC KEY-----\n';
const MAX_MANIFEST_BYTES = 128 * 1024;
const MAX_RELEASE_NOTES_LENGTH = 4000;

function compareVersions(a, b) {
  const left = String(a).replace(/^v/i, '').trim().split(/[.-]/).map((part) => parseInt(part, 10) || 0);
  const right = String(b).replace(/^v/i, '').trim().split(/[.-]/).map((part) => parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function isValidVersion(value) {
  if (typeof value !== 'string') return false;
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(value)) return false;
  return value.length <= 64;
}

function isValidSha512Base64(value) {
  if (typeof value !== 'string' || value.length !== 88) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    return Buffer.from(value, 'base64').length === 64;
  } catch (err) {
    return false;
  }
}

function isSafeInstallerName(name, version) {
  if (typeof name !== 'string' || !name || name.length > 160) return false;
  if (name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) return false;
  if (pathBasename(name) !== name) return false;
  if (!/^NetPulse-Setup-[0-9A-Za-z._-]+\.exe$/.test(name)) return false;
  if (isValidVersion(version) && name !== `NetPulse-Setup-${version}.exe`) return false;
  return true;
}

function pathBasename(value) {
  return String(value).split(/[\\/]/).pop();
}

function sanitizeReleaseNotes(value) {
  let text = '';
  if (typeof value === 'string') {
    text = value;
  } else if (Array.isArray(value)) {
    text = value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item.note === 'string') return item.note;
        return '';
      })
      .filter((item) => item.trim())
      .join('\n\n');
  }
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (text.length > MAX_RELEASE_NOTES_LENGTH) {
    text = `${text.slice(0, MAX_RELEASE_NOTES_LENGTH).trimEnd()}…`;
  }
  return text;
}

function publicKeyFromPrivate(privateKeyPem) {
  const key = crypto.createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('The update signing key is not an Ed25519 key.');
  }
  return crypto.createPublicKey(key).export({ type: 'spki', format: 'pem' });
}

function signManifestBody(bodyBuffer, privateKeyPem) {
  const body = Buffer.isBuffer(bodyBuffer) ? bodyBuffer : Buffer.from(String(bodyBuffer), 'utf8');
  if (body.length === 0 || body.length > MAX_MANIFEST_BYTES) {
    throw new Error('Update manifest size is not valid.');
  }
  const key = crypto.createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('The update signing key is not an Ed25519 key.');
  }
  const signature = crypto.sign(null, body, key);
  return {
    signature,
    prefix: Buffer.from(UPDATE_SIGNATURE_PREFIX, 'utf8'),
    signed: Buffer.concat([
      Buffer.from(UPDATE_SIGNATURE_PREFIX, 'utf8'),
      Buffer.from(signature.toString('base64'), 'utf8'),
      Buffer.from('\n', 'utf8'),
      body
    ])
  };
}

function verifyManifestBytes(raw, publicKeyPem = UPDATE_MANIFEST_PUBLIC_KEY) {
  let rawBuffer;
  if (Buffer.isBuffer(raw)) rawBuffer = raw;
  else if (typeof raw === 'string') rawBuffer = Buffer.from(raw, 'utf8');
  else return { ok: false, error: 'manifest-invalid' };

  if (rawBuffer.length === 0 || rawBuffer.length > MAX_MANIFEST_BYTES) {
    return { ok: false, error: 'manifest-invalid' };
  }

  const prefix = Buffer.from(UPDATE_SIGNATURE_PREFIX, 'utf8');
  if (rawBuffer.length <= prefix.length || !rawBuffer.subarray(0, prefix.length).equals(prefix)) {
    return { ok: false, error: 'manifest-unsigned' };
  }

  const firstNewline = rawBuffer.indexOf(0x0a);
  if (firstNewline <= prefix.length) return { ok: false, error: 'manifest-unsigned' };

  let signatureText = rawBuffer.subarray(prefix.length, firstNewline).toString('utf8').trim();
  if (signatureText.endsWith('\r')) signatureText = signatureText.slice(0, -1).trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signatureText)) return { ok: false, error: 'manifest-unsigned' };
  const signature = Buffer.from(signatureText, 'base64');
  if (signature.length !== 64) return { ok: false, error: 'manifest-unsigned' };

  const body = rawBuffer.subarray(firstNewline + 1);
  if (body.length === 0) return { ok: false, error: 'manifest-invalid' };

  let key;
  try {
    key = crypto.createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') return { ok: false, error: 'manifest-key' };
  } catch (err) {
    return { ok: false, error: 'manifest-key' };
  }

  let verified = false;
  try {
    verified = crypto.verify(null, body, key, signature);
  } catch (err) {
    return { ok: false, error: 'manifest-signature-invalid' };
  }
  if (!verified) return { ok: false, error: 'manifest-signature-invalid' };

  let data;
  try {
    data = yaml.load(body.toString('utf8'));
  } catch (err) {
    return { ok: false, error: 'manifest-invalid' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: 'manifest-invalid' };
  }

  const version = typeof data.version === 'string' ? data.version.trim() : '';
  if (!isValidVersion(version)) return { ok: false, error: 'manifest-version' };

  const fileName = typeof data.path === 'string' ? data.path.trim() : '';
  if (!isSafeInstallerName(fileName, version)) return { ok: false, error: 'manifest-path' };

  const sha512 = typeof data.sha512 === 'string' ? data.sha512 : '';
  if (!isValidSha512Base64(sha512)) return { ok: false, error: 'manifest-sha512' };

  if (!Array.isArray(data.files) || data.files.length !== 1) {
    return { ok: false, error: 'manifest-files' };
  }
  const file = data.files[0];
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    return { ok: false, error: 'manifest-files' };
  }
  const fileUrl = typeof file.url === 'string' ? file.url : '';
  if (fileUrl !== fileName) return { ok: false, error: 'manifest-files' };
  if (file.sha512 !== sha512) return { ok: false, error: 'manifest-files' };

  let size = 0;
  if (file.size !== undefined) {
    const parsedSize = Number(file.size);
    if (!Number.isSafeInteger(parsedSize) || parsedSize <= 0) {
      return { ok: false, error: 'manifest-files' };
    }
    size = parsedSize;
  }

  const releaseDate = typeof data.releaseDate === 'string' ? data.releaseDate.slice(0, 64) : '';

  return {
    ok: true,
    manifest: {
      version,
      path: fileName,
      sha512,
      size,
      releaseDate,
      releaseNotes: sanitizeReleaseNotes(data.releaseNotes),
      files: [{ url: fileUrl, sha512: file.sha512, size }]
    }
  };
}

function updateInfoMatchesManifest(updateInfo, manifest) {
  if (!updateInfo || typeof updateInfo !== 'object') return { ok: false, error: 'manifest-mismatch' };
  if (!manifest || typeof manifest !== 'object') return { ok: false, error: 'manifest-mismatch' };
  if (String(updateInfo.version || '') !== manifest.version) return { ok: false, error: 'manifest-mismatch' };
  if (String(updateInfo.path || '') !== manifest.path) return { ok: false, error: 'manifest-mismatch' };
  if (String(updateInfo.sha512 || '') !== manifest.sha512) return { ok: false, error: 'manifest-mismatch' };
  if (!Array.isArray(updateInfo.files) || updateInfo.files.length !== 1) {
    return { ok: false, error: 'manifest-mismatch' };
  }
  const file = updateInfo.files[0];
  if (!file || typeof file !== 'object') return { ok: false, error: 'manifest-mismatch' };
  if (String(file.url || '') !== manifest.path) return { ok: false, error: 'manifest-mismatch' };
  if (String(file.sha512 || '') !== manifest.sha512) return { ok: false, error: 'manifest-mismatch' };
  if (manifest.size > 0 && file.size !== undefined && Number(file.size) !== manifest.size) {
    return { ok: false, error: 'manifest-mismatch' };
  }
  return { ok: true };
}

function verifyFileSha512(filePath, expectedBase64) {
  return new Promise((resolve) => {
    if (!isValidSha512Base64(expectedBase64)) {
      resolve({ ok: false, error: 'manifest-sha512' });
      return;
    }
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (err) {
      resolve({ ok: false, error: 'file-missing' });
      return;
    }
    if (!stat.isFile() || stat.size === 0) {
      resolve({ ok: false, error: 'file-missing' });
      return;
    }
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    stream.on('error', () => finish({ ok: false, error: 'file-read' }));
    hash.on('error', () => finish({ ok: false, error: 'file-read' }));
    stream.on('end', () => {
      try {
        hash.end();
      } catch (err) {
        /* the stream already ended the hash */
      }
    });
    hash.on('finish', () => {
      const actual = Buffer.from(hash.digest('base64'), 'utf8');
      const expected = Buffer.from(expectedBase64, 'utf8');
      const ok = actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
      finish({ ok, actual: actual.toString('utf8'), error: ok ? '' : 'file-sha512' });
    });
    stream.pipe(hash);
  });
}

function isSafeGithubReleasePage(url) {
  if (typeof url !== 'string' || !url || url.length > 2048) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    if (parsed.hostname.toLowerCase() !== 'github.com') return false;
    return /^\/Abolfazl450\/NetPulse(\/|$)/i.test(parsed.pathname.replace(/\/+/g, '/'));
  } catch (err) {
    return false;
  }
}

module.exports = {
  UPDATE_RELEASES_PAGE,
  UPDATE_API_URL,
  UPDATE_FEED_URL,
  UPDATE_SIGNATURE_PREFIX,
  UPDATE_MANIFEST_PUBLIC_KEY,
  MAX_MANIFEST_BYTES,
  MAX_RELEASE_NOTES_LENGTH,
  compareVersions,
  isValidVersion,
  isValidSha512Base64,
  isSafeInstallerName,
  sanitizeReleaseNotes,
  publicKeyFromPrivate,
  signManifestBody,
  verifyManifestBytes,
  updateInfoMatchesManifest,
  verifyFileSha512,
  isSafeGithubReleasePage
};
